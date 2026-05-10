import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { query } from "../db/pool.js";
import type { LlmMessage } from "../llm/types.js";
import { config } from "../config.js";
import { listFallbackApprovals, type ApprovalRecord } from "../approvals/approvalStore.js";

export interface SessionRecord {
  id: string;
  user_id: string;
  project_id?: string | null;
  title: string;
  status: string;
  summary?: string | null;
  task_state: Record<string, unknown>;
  model_provider?: string | null;
  model_name?: string | null;
  created_at?: Date;
  updated_at?: Date;
}

export interface CommandMemoryRecord {
  tool_name: string;
  command: string;
  risk_level: string;
  status: string;
  exit_code?: number | null;
  stdout?: string | null;
  stderr?: string | null;
  started_at?: Date;
  finished_at?: Date | null;
}

export interface SessionSnapshot {
  session: SessionRecord | null;
  messages: SessionMessageRecord[];
  commands: CommandMemoryRecord[];
  pendingApprovals: ApprovalRecord[];
}

export interface SessionMessageRecord extends LlmMessage {
  metadata?: Record<string, unknown>;
}

const fallbackMessages = new Map<string, SessionMessageRecord[]>();
const fallbackSessions = new Map<string, SessionRecord>();
const fallbackStorePath = resolve(config.agentWorkspace, ".agent-state/session-memory.json");
let fallbackLoaded = false;
let persistQueue: Promise<void> = Promise.resolve();

interface FallbackStore {
  sessions: SessionRecord[];
  messages: Record<string, SessionMessageRecord[]>;
}

export class SessionMemory {
  async ensureSession(input: { sessionId: string; userId: string; projectId?: string; provider?: string; model?: string }) {
    await loadFallbackStore();
    const existing = await this.getSession(input.sessionId);
    if (existing) return existing;
    const record: SessionRecord = {
      id: input.sessionId,
      user_id: input.userId,
      project_id: input.projectId ?? null,
      title: "DevOps session",
      status: "active",
      summary: null,
      task_state: {},
      model_provider: input.provider ?? null,
      model_name: input.model ?? null
    };
    fallbackSessions.set(input.sessionId, record);
    await persistFallbackStore();
    await query(
      `INSERT INTO sessions(id, user_id, project_id, title, status, model_provider, model_name)
       VALUES ($1, $2, $3, $4, 'active', $5, $6)
       ON CONFLICT (id) DO UPDATE SET updated_at = now(), model_provider = EXCLUDED.model_provider, model_name = EXCLUDED.model_name`,
      [input.sessionId, input.userId, input.projectId ?? null, record.title, input.provider ?? null, input.model ?? null]
    ).catch(() => undefined);
    return record;
  }

  async append(sessionId: string, role: LlmMessage["role"], content: string, metadata: Record<string, unknown> = {}) {
    await loadFallbackStore();
    const messages = fallbackMessages.get(sessionId) ?? [];
    messages.push({ role, content, metadata });
    fallbackMessages.set(sessionId, messages.slice(-100));
    await persistFallbackStore();
    await query(`INSERT INTO messages(session_id, role, content, metadata) VALUES ($1, $2, $3, $4)`, [sessionId, role, content, metadata]).catch(() => undefined);
  }

  async recent(sessionId: string, limit = 20): Promise<SessionMessageRecord[]> {
    await loadFallbackStore();
    const result = await query<{ role: LlmMessage["role"]; content: string; metadata: Record<string, unknown> | null }>(
      `SELECT role, content, metadata FROM messages WHERE session_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [sessionId, limit]
    ).catch(() => ({ rows: [] as { role: LlmMessage["role"]; content: string; metadata: Record<string, unknown> | null }[] }));
    if (result.rows.length > 0) {
      return result.rows
        .reverse()
        .map((row) => ({ role: row.role, content: row.content, metadata: row.metadata ?? undefined }));
    }
    return (fallbackMessages.get(sessionId) ?? []).slice(-limit);
  }

  async getSession(sessionId: string): Promise<SessionRecord | null> {
    await loadFallbackStore();
    const result = await query<SessionRecord>(`SELECT * FROM sessions WHERE id = $1`, [sessionId]).catch(() => ({ rows: [] }));
    return result.rows[0] ?? fallbackSessions.get(sessionId) ?? null;
  }

  async listSessions(userId: string, limit = 50) {
    await loadFallbackStore();
    const result = await query<SessionRecord>(
      `SELECT * FROM sessions WHERE user_id = $1 ORDER BY updated_at DESC LIMIT $2`,
      [userId, limit]
    ).catch(() => ({ rows: [] }));
    if (result.rows.length > 0) return result.rows;
    return [...fallbackSessions.values()].filter((session) => session.user_id === userId).slice(0, limit);
  }

  async recentCommands(sessionId: string, limit = 10) {
    const result = await query<CommandMemoryRecord>(
      `SELECT tool_name, command, risk_level, status, exit_code, stdout, stderr, started_at, finished_at
       FROM command_runs
       WHERE session_id = $1
       ORDER BY started_at DESC
       LIMIT $2`,
      [sessionId, limit]
    ).catch(() => ({ rows: [] }));
    return result.rows;
  }

  async updateSummary(sessionId: string, summary: string) {
    await loadFallbackStore();
    const fallback = fallbackSessions.get(sessionId);
    if (fallback) fallbackSessions.set(sessionId, { ...fallback, summary, updated_at: new Date() });
    await persistFallbackStore();
    await query(`UPDATE sessions SET summary = $1, updated_at = now() WHERE id = $2`, [summary, sessionId]).catch(() => undefined);
  }

  async updateTaskState(sessionId: string, taskState: Record<string, unknown>) {
    await loadFallbackStore();
    const fallback = fallbackSessions.get(sessionId);
    if (fallback) fallbackSessions.set(sessionId, { ...fallback, task_state: taskState, updated_at: new Date() });
    await persistFallbackStore();
    await query(`UPDATE sessions SET task_state = $1, updated_at = now() WHERE id = $2`, [taskState, sessionId]).catch(() => undefined);
  }

  async mergeTaskState(sessionId: string, taskStatePatch: Record<string, unknown>) {
    const session = await this.getSession(sessionId);
    const merged = { ...(session?.task_state ?? {}), ...taskStatePatch };
    await this.updateTaskState(sessionId, merged);
    return merged;
  }

  async pendingApprovals(sessionId: string): Promise<ApprovalRecord[]> {
    const result = await query<ApprovalRecord>(
      `SELECT *
       FROM approval_requests
       WHERE session_id = $1
         AND status = 'pending'
         AND expires_at > now()
       ORDER BY created_at DESC`,
      [sessionId]
    ).catch(() => ({ rows: [] as ApprovalRecord[] }));
    const fallback = listFallbackApprovals().filter((approval) => approval.session_id === sessionId);
    const seen = new Set(result.rows.map((approval) => approval.id));
    return [...result.rows, ...fallback.filter((approval) => !seen.has(approval.id))];
  }

  async snapshot(sessionId: string): Promise<SessionSnapshot> {
    const [session, messages, commands, pendingApprovals] = await Promise.all([
      this.getSession(sessionId),
      this.recent(sessionId, 20),
      this.recentCommands(sessionId, 10),
      this.pendingApprovals(sessionId)
    ]);
    return { session, messages, commands, pendingApprovals };
  }
}

async function loadFallbackStore() {
  if (fallbackLoaded) return;
  fallbackLoaded = true;
  const raw = await readFile(fallbackStorePath, "utf8").catch(() => "");
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw) as FallbackStore;
    for (const session of parsed.sessions ?? []) {
      fallbackSessions.set(session.id, session);
    }
    for (const [sessionId, messages] of Object.entries(parsed.messages ?? {})) {
      fallbackMessages.set(sessionId, messages.slice(-100));
    }
  } catch {
    // Ignore corrupt fallback state; PostgreSQL remains the source of truth when available.
  }
}

async function persistFallbackStore() {
  persistQueue = persistQueue.then(async () => {
    const store: FallbackStore = {
      sessions: [...fallbackSessions.values()],
      messages: Object.fromEntries([...fallbackMessages.entries()])
    };
    await mkdir(dirname(fallbackStorePath), { recursive: true });
    await writeFile(fallbackStorePath, JSON.stringify(store, null, 2));
  });
  await persistQueue;
}
