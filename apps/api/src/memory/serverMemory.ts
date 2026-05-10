import { query } from "../db/pool.js";
import { parseSshTargetValue } from "../routes/serverInventory.js";

export interface RememberServerInput {
  userId: string;
  sessionId: string;
  target: string;
  sshCommand: string;
  commandRunId?: string;
}

export async function rememberSshServer(input: RememberServerInput) {
  const parsed = parseSshTargetValue(input.target);
  if (!parsed.host) return null;

  const sshTarget = `${parsed.username ? `${parsed.username}@` : ""}${parsed.host}${parsed.port !== 22 ? `:${parsed.port}` : ""}`;
  const name = defaultServerName(parsed);
  const tags = ["ssh", "auto-discovered"];
  const result = await query<{ id: string }>(
    `INSERT INTO servers(user_id, name, host, port, username, auth_type, tags, ssh_target, ssh_command, last_seen_at, last_session_id)
     VALUES ($1, $2, $3, $4, $5, 'ssh', $6, $7, $8, now(), $9)
     ON CONFLICT (user_id, ssh_target) WHERE ssh_target IS NOT NULL
     DO UPDATE SET
       host = EXCLUDED.host,
       port = EXCLUDED.port,
       username = EXCLUDED.username,
       auth_type = COALESCE(servers.auth_type, EXCLUDED.auth_type),
       ssh_command = EXCLUDED.ssh_command,
       last_seen_at = now(),
       last_session_id = EXCLUDED.last_session_id,
       tags = (
         SELECT array_agg(DISTINCT tag)
         FROM unnest(COALESCE(servers.tags, '{}') || EXCLUDED.tags) AS tag
       )
     RETURNING id`,
    [input.userId, name, parsed.host, parsed.port, parsed.username, tags, sshTarget, input.sshCommand, input.sessionId]
  ).catch(() => ({ rows: [] }));

  const serverId = result.rows[0]?.id ?? null;
  if (serverId && input.commandRunId) {
    await query(`UPDATE command_runs SET server_id = $1 WHERE id = $2`, [serverId, input.commandRunId]).catch(() => undefined);
  }
  return serverId;
}

function defaultServerName(target: { username: string | null; host: string; port: number }) {
  const base = target.username ? `${target.username}@${target.host}` : target.host;
  return target.port === 22 ? base : `${base}:${target.port}`;
}
