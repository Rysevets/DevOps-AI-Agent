import { query } from "../db/pool.js";

export class ProjectMemory {
  async save(input: { userId: string; projectId?: string; sessionId?: string; scope: "session" | "project" | "global"; kind: string; content: string; metadata?: Record<string, unknown> }) {
    await query(
      `INSERT INTO memory_items(user_id, project_id, session_id, scope, kind, content, metadata)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [input.userId, input.projectId ?? null, input.sessionId ?? null, input.scope, input.kind, input.content, input.metadata ?? {}]
    ).catch(() => undefined);
  }

  async recent(input: { userId: string; projectId?: string; sessionId?: string; limit?: number }) {
    const result = await query<{ scope: string; kind: string; content: string; metadata: Record<string, unknown>; created_at: Date }>(
      `SELECT scope, kind, content, metadata, created_at
       FROM memory_items
       WHERE user_id = $1
         AND ($2::uuid IS NULL OR project_id = $2)
         AND ($3::uuid IS NULL OR session_id = $3 OR scope = 'project')
       ORDER BY created_at DESC
       LIMIT $4`,
      [input.userId, input.projectId ?? null, input.sessionId ?? null, input.limit ?? 10]
    ).catch(() => ({ rows: [] }));
    return result.rows;
  }
}
