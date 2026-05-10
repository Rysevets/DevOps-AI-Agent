import { query } from "../db/pool.js";
import { redactSecrets } from "../utils/redact.js";

export interface AuditEvent {
  userId?: string;
  sessionId?: string;
  eventType: string;
  severity?: "debug" | "info" | "warning" | "error";
  payload: Record<string, unknown>;
}

export class AuditLogger {
  async record(event: AuditEvent) {
    const safePayload = JSON.parse(redactSecrets(JSON.stringify(event.payload)));
    await query(
      `INSERT INTO audit_logs(user_id, session_id, event_type, severity, payload)
       VALUES ($1, $2, $3, $4, $5)`,
      [event.userId ?? null, event.sessionId ?? null, event.eventType, event.severity ?? "info", safePayload]
    ).catch(() => undefined);
  }
}
