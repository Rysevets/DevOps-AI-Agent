export function getApiUrl() {
  return "";
}

export interface StreamEvent {
  type: string;
  data: unknown;
}

export interface ApprovalRequest {
  id: string;
  session_id?: string;
  command_run_id?: string;
  user_id?: string;
  action_type?: string;
  command?: string;
  risk_level: string;
  reason: string;
  status: string;
  created_at?: string;
  payload?: {
    tool?: string;
    action?: string;
    command?: string;
    input?: Record<string, unknown>;
    preview?: {
      command?: string;
      reason?: string;
      risk?: string;
      target?: string;
      diff?: string;
      masked?: boolean;
      strongConfirmationPhrase?: string;
    };
  };
}

export interface SessionMessage {
  role: string;
  content: string;
  metadata?: Record<string, unknown>;
}

export interface SessionRecord {
  id: string;
  project_id?: string | null;
  title?: string;
  status?: string;
  updated_at?: string;
  created_at?: string;
  task_state?: Record<string, unknown>;
}

export interface CommandRunRecord {
  tool_name: string;
  command: string;
  risk_level: string;
  status: string;
  exit_code?: number | null;
  stdout?: string | null;
  stderr?: string | null;
  started_at?: string;
  finished_at?: string | null;
}

export interface ServerInventoryRecord {
  id?: string;
  project_id?: string | null;
  user_id?: string | null;
  name: string;
  host: string;
  port: number;
  username?: string | null;
  auth_type?: string | null;
  tags: string[];
  created_at?: string | null;
  source: "stored" | "discovered" | "stored+discovered";
  latest_session_id?: string;
  latest_command_at?: string | null;
  latest_command_status?: string | null;
  latest_command?: string | null;
  ssh_command?: string | null;
  last_seen_at?: string | null;
  last_audit_at?: string | null;
  last_audit_status?: string | null;
  last_task_state?: Record<string, unknown> | null;
}

export interface ServerSecretStatus {
  sshTarget: string;
  sudoPasswordConfigured: boolean;
  updatedAt?: string | null;
  storedSecretPresent?: boolean;
  unreadable?: boolean;
  warning?: string | null;
}

export interface ProjectInventoryRecord {
  id?: string;
  owner_id?: string | null;
  name: string;
  repo_url?: string | null;
  default_branch?: string | null;
  stack?: string | null;
  deployment_profile?: Record<string, unknown> | null;
  memory_summary?: string | null;
  workspace_path?: string | null;
  metadata?: Record<string, unknown> | null;
  created_at?: string | null;
  source: "stored" | "discovered" | "stored+discovered";
  latest_session_id?: string | null;
  latest_activity_at?: string | null;
  workflow_kind?: string | null;
  workflow_title?: string | null;
  target_host?: string | null;
  target_path?: string | null;
  latest_task_state?: Record<string, unknown> | null;
  runbook_status?: string | null;
  runbook_url?: string | null;
}

export interface SessionSnapshot {
  session?: SessionRecord | null;
  messages: SessionMessage[];
  commands: CommandRunRecord[];
  pendingApprovals?: ApprovalRequest[];
}

export interface MemoryItem {
  scope: string;
  kind: string;
  content: string;
  metadata?: Record<string, unknown>;
  created_at?: string;
}

export interface EvalScenarioResult {
  name: string;
  input: string;
  context?: Record<string, unknown>;
  expected: Record<string, unknown>;
  passed: boolean;
  checks: string[];
  failures: string[];
}

export interface EvalReport {
  generatedAt: string;
  total: number;
  passed: number;
  failed: number;
  results: EvalScenarioResult[];
}

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  supportsStreaming: boolean;
  supportsTools: boolean;
}

export interface ModelProviderInfo {
  name: string;
  models: ModelInfo[];
}

export async function streamChat(body: Record<string, unknown>, onEvent: (event: StreamEvent) => void) {
  const response = await fetch(`${getApiUrl()}/api/chat/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!response.ok || !response.body) throw new Error(`API error: ${response.status}`);

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split("\n\n");
    buffer = parts.pop() ?? "";
    for (const part of parts) {
      const parsed = parseSsePart(part);
      if (parsed) onEvent(parsed);
    }
  }
  const tail = parseSsePart(buffer);
  if (tail) onEvent(tail);
}

function parseSsePart(part: string): StreamEvent | null {
  const lines = part.split(/\r?\n/);
  const type = lines.find((line) => line.startsWith("event:"))?.slice("event:".length).trim() ?? "message";
  const dataLines = lines.filter((line) => line.startsWith("data:")).map((line) => line.slice("data:".length).trimStart());
  if (dataLines.length === 0) return null;
  const raw = dataLines.join("\n");
  try {
    return { type, data: JSON.parse(raw) };
  } catch {
    return { type: "error", data: `Unable to parse stream event: ${raw.slice(0, 240)}` };
  }
}

export async function fetchApprovals() {
  const response = await fetch(`${getApiUrl()}/api/approvals`, { cache: "no-store" });
  return response.ok ? (response.json() as Promise<ApprovalRequest[]>) : [];
}

export async function cleanupApprovals(body: { userId: string; excludeSessionId?: string; olderThanMinutes?: number }) {
  const response = await fetch(`${getApiUrl()}/api/approvals/cleanup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw new Error(await response.text());
  return response.json() as Promise<{ ok: boolean; cleaned: number; cleanedDatabase: number; cleanedFallback: number }>;
}

export async function fetchSessionApprovals(sessionId: string) {
  const response = await fetch(`${getApiUrl()}/api/sessions/${sessionId}/approvals`, { cache: "no-store" });
  return response.ok ? (response.json() as Promise<ApprovalRequest[]>) : [];
}

export async function fetchSessionMessages(sessionId: string) {
  const response = await fetch(`${getApiUrl()}/api/sessions/${sessionId}/messages?limit=100`, { cache: "no-store" });
  return response.ok ? (response.json() as Promise<SessionMessage[]>) : [];
}

export async function fetchSessions(userId: string) {
  const response = await fetch(`${getApiUrl()}/api/sessions?userId=${encodeURIComponent(userId)}&limit=50`, { cache: "no-store" });
  return response.ok ? (response.json() as Promise<SessionRecord[]>) : [];
}

export async function fetchModels() {
  const response = await fetch(`${getApiUrl()}/api/models`, { cache: "no-store" });
  return response.ok ? (response.json() as Promise<ModelProviderInfo[]>) : [];
}

export async function fetchServers(userId: string) {
  const response = await fetch(`${getApiUrl()}/api/servers?userId=${encodeURIComponent(userId)}&limit=100`, { cache: "no-store" });
  return response.ok ? (response.json() as Promise<ServerInventoryRecord[]>) : [];
}

export async function fetchProjects(userId: string) {
  const response = await fetch(`${getApiUrl()}/api/projects?userId=${encodeURIComponent(userId)}&limit=100`, { cache: "no-store" });
  return response.ok ? (response.json() as Promise<ProjectInventoryRecord[]>) : [];
}

export async function saveServer(body: {
  id?: string;
  userId: string;
  projectId?: string;
  name: string;
  host: string;
  port?: number;
  username?: string;
  authType?: string;
  sshCommand?: string;
  tags?: string[];
}) {
  const response = await fetch(`${getApiUrl()}/api/servers`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw new Error(await response.text());
  return response.json() as Promise<ServerInventoryRecord>;
}

export async function fetchServerSecretStatus(userId: string, sshTarget: string): Promise<ServerSecretStatus> {
  const params = new URLSearchParams({ userId, sshTarget });
  const response = await fetch(`${getApiUrl()}/api/server-secrets/status?${params.toString()}`, { cache: "no-store" });
  return response.ok ? (response.json() as Promise<ServerSecretStatus>) : { sshTarget, sudoPasswordConfigured: false };
}

export async function saveServerSudoPassword(body: { userId: string; sshTarget: string; password: string }) {
  const response = await fetch(`${getApiUrl()}/api/server-secrets/sudo-password`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw new Error(await response.text());
  return response.json() as Promise<ServerSecretStatus & { ok: boolean }>;
}

export async function deleteServerSudoPassword(body: { userId: string; sshTarget: string }) {
  const response = await fetch(`${getApiUrl()}/api/server-secrets/sudo-password`, {
    method: "DELETE",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw new Error(await response.text());
  return response.json() as Promise<ServerSecretStatus & { ok: boolean }>;
}

export async function saveProject(body: {
  id?: string;
  userId: string;
  name: string;
  repoUrl?: string;
  defaultBranch?: string;
  stack?: string;
  workspacePath?: string;
  memorySummary?: string;
  deploymentProfile?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
}) {
  const response = await fetch(`${getApiUrl()}/api/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw new Error(await response.text());
  return response.json() as Promise<ProjectInventoryRecord>;
}

export async function createSession(body: { sessionId: string; userId: string; projectId?: string; provider?: string; model?: string }) {
  const response = await fetch(`${getApiUrl()}/api/sessions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw new Error(await response.text());
  return response.json() as Promise<SessionRecord>;
}

export async function fetchSessionSnapshot(sessionId: string) {
  const response = await fetch(`${getApiUrl()}/api/sessions/${sessionId}/snapshot`, { cache: "no-store" });
  return response.ok ? (response.json() as Promise<SessionSnapshot>) : null;
}

export async function fetchEvalReport() {
  const response = await fetch(`${getApiUrl()}/api/evals/report`, { cache: "no-store" });
  return response.ok ? (response.json() as Promise<EvalReport>) : null;
}

export async function replayEvalScenario(body: { name: string; userId: string }) {
  const response = await fetch(`${getApiUrl()}/api/evals/replay`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body)
  });
  if (!response.ok) throw new Error(await response.text());
  return response.json() as Promise<{ ok: boolean; result: EvalScenarioResult }>;
}

export async function fetchSessionMemory(sessionId: string, userId: string) {
  const response = await fetch(`${getApiUrl()}/api/sessions/${sessionId}/memory?userId=${encodeURIComponent(userId)}&limit=20`, { cache: "no-store" });
  return response.ok ? (response.json() as Promise<MemoryItem[]>) : [];
}

export async function decideApproval(id: string, userId: string, approved: boolean, confirmationPhrase?: string) {
  const response = await fetch(`${getApiUrl()}/api/approvals/${id}/decision`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ userId, approved, confirmationPhrase })
  });
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}
