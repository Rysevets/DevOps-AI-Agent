export interface StoredServerRow {
  id: string;
  project_id?: string | null;
  user_id?: string | null;
  name: string;
  host: string;
  port: number;
  username?: string | null;
  auth_type?: string | null;
  ssh_target?: string | null;
  ssh_command?: string | null;
  last_seen_at?: Date | string | null;
  last_session_id?: string | null;
  tags?: string[] | null;
  created_at?: Date | string | null;
}

export interface DiscoveredServerEvidence {
  session_id: string;
  command: string;
  status: string;
  started_at?: Date | string | null;
  session_updated_at?: Date | string | null;
  task_state?: Record<string, unknown> | null;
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

interface ParsedSshTarget {
  username: string | null;
  host: string;
  port: number;
}

export function buildServerInventory(stored: StoredServerRow[], evidence: DiscoveredServerEvidence[]) {
  const byKey = new Map<string, ServerInventoryRecord>();

  for (const item of stored) {
    const parsed = parseSshTargetValue(item.username ? `${item.username}@${item.host}:${item.port}` : `${item.host}:${item.port}`);
    const key = serverKey(parsed.username ?? item.username ?? null, parsed.host ?? item.host, parsed.port ?? item.port ?? 22);
    byKey.set(key, {
      id: item.id,
      project_id: item.project_id ?? null,
      user_id: item.user_id ?? null,
      name: item.name,
      host: parsed.host ?? item.host,
      port: parsed.port ?? item.port ?? 22,
      username: parsed.username ?? item.username ?? null,
      auth_type: item.auth_type ?? null,
      tags: item.tags ?? [],
      created_at: normalizeDate(item.created_at),
      ssh_command: item.ssh_command ?? canonicalSshCommand(parsed),
      last_seen_at: normalizeDate(item.last_seen_at),
      latest_session_id: item.last_session_id ?? undefined,
      source: "stored"
    });
  }

  for (const row of evidence) {
    const target = extractSshTargetFromCommand(row.command) ?? extractTaskStateTarget(row.task_state);
    if (!target) continue;
    const parsed = parseSshTargetValue(target);
    if (!isUsableTarget(parsed)) continue;
    const key = serverKey(parsed.username, parsed.host, parsed.port);
    const current = byKey.get(key);
    const commandAt = normalizeDate(row.started_at) ?? normalizeDate(row.session_updated_at);
    const isAudit = isAuditEvidence(row.command, row.task_state);
    const merged: ServerInventoryRecord = {
      id: current?.id,
      project_id: current?.project_id ?? null,
      user_id: current?.user_id ?? null,
      name: current?.name ?? defaultName(parsed),
      host: current?.host ?? parsed.host,
      port: current?.port ?? parsed.port,
      username: current?.username ?? parsed.username,
      auth_type: current?.auth_type ?? null,
      tags: current?.tags ?? [],
      created_at: current?.created_at ?? null,
      source: current?.source === "stored" || current?.source === "stored+discovered" ? "stored+discovered" : "discovered",
      latest_session_id: chooseLatest(current?.latest_command_at, commandAt, current?.latest_session_id, row.session_id),
      latest_command_at: newest(current?.latest_command_at, commandAt),
      latest_command_status: chooseValue(current?.latest_command_at, commandAt, current?.latest_command_status, row.status),
      latest_command: chooseValue(current?.latest_command_at, commandAt, current?.latest_command, row.command),
      ssh_command: current?.ssh_command ?? canonicalSshCommand(parsed),
      last_seen_at: newest(current?.last_seen_at, commandAt),
      last_audit_at: isAudit ? newest(current?.last_audit_at, commandAt) : current?.last_audit_at ?? null,
      last_audit_status: isAudit ? chooseValue(current?.last_audit_at, commandAt, current?.last_audit_status, row.status) : current?.last_audit_status ?? null,
      last_task_state: isAudit ? row.task_state ?? current?.last_task_state ?? null : current?.last_task_state ?? row.task_state ?? null
    };
    byKey.set(key, merged);
  }

  return [...byKey.values()].sort((left, right) => {
    const leftTime = Date.parse(String(left.latest_command_at ?? left.last_seen_at ?? left.last_audit_at ?? left.created_at ?? "")) || 0;
    const rightTime = Date.parse(String(right.latest_command_at ?? right.last_seen_at ?? right.last_audit_at ?? right.created_at ?? "")) || 0;
    return rightTime - leftTime || left.name.localeCompare(right.name);
  });
}

export function extractSshTargetFromCommand(command: string) {
  const tokens = splitShell(command);
  if (tokens[0] !== "ssh") return null;
  let index = 1;
  while (index < tokens.length && tokens[index]?.startsWith("-")) {
    const option = tokens[index] ?? "";
    index += 1;
    if (["-o", "-p", "-i", "-F", "-J", "-l"].includes(option) && index < tokens.length) index += 1;
  }
  return tokens[index] ?? null;
}

export function parseSshTargetValue(target: string): ParsedSshTarget {
  const clean = target.trim().replace(/^['"`]|['"`]$/g, "");
  const atIndex = clean.indexOf("@");
  const username = atIndex >= 0 ? clean.slice(0, atIndex) || null : null;
  const hostPort = sanitizeHostToken(atIndex >= 0 ? clean.slice(atIndex + 1) : clean);
  const ipv6Match = hostPort.match(/^\[([0-9a-f:]+)\](?::(\d+))?$/i);
  if (ipv6Match) {
    return { username, host: sanitizeHostToken(ipv6Match[1] ?? ""), port: Number(ipv6Match[2] ?? 22) };
  }
  const portMatch = hostPort.match(/^([^:]+):(\d+)$/);
  if (portMatch) {
    return { username, host: sanitizeHostToken(portMatch[1] ?? ""), port: Number(portMatch[2] ?? 22) };
  }
  return { username, host: hostPort, port: 22 };
}

function extractTaskStateTarget(taskState?: Record<string, unknown> | null) {
  const target = typeof taskState?.target_host === "string" ? taskState.target_host : null;
  return target && target.trim() ? target : null;
}

function defaultName(target: { username: string | null; host: string; port: number }) {
  return target.username ? `${target.username}@${target.host}` : target.host;
}

function canonicalSshCommand(target: { username: string | null; host: string; port: number }) {
  const destination = `${target.username ? `${target.username}@` : ""}${target.host}`;
  return target.port === 22 ? `ssh ${destination}` : `ssh -p ${target.port} ${destination}`;
}

function isUsableTarget(target: ParsedSshTarget) {
  return Boolean(target.host) && !/[|'"`\s]/.test(target.host);
}

function isAuditEvidence(command: string, taskState?: Record<string, unknown> | null) {
  const workflow = typeof taskState?.workflow_kind === "string" ? taskState.workflow_kind : "";
  return workflow === "ssh_audit" || (/uname -a/.test(command) && /\b(df -h|systemctl --failed|cat \/etc\/os-release)\b/.test(command));
}

function normalizeDate(value?: Date | string | null) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function sanitizeHostToken(value: string) {
  return value.trim().replace(/[.,;!?]+$/g, "");
}

function newest(current?: string | null, incoming?: string | null) {
  if (!current) return incoming ?? null;
  if (!incoming) return current;
  return Date.parse(incoming) >= Date.parse(current) ? incoming : current;
}

function chooseValue<T>(currentAt: string | null | undefined, incomingAt: string | null | undefined, currentValue: T | null | undefined, incomingValue: T | null | undefined) {
  if (!incomingValue) return currentValue ?? null;
  if (!currentValue) return incomingValue;
  if (!incomingAt) return currentValue;
  if (!currentAt) return incomingValue;
  return Date.parse(incomingAt) >= Date.parse(currentAt) ? incomingValue : currentValue;
}

function chooseLatest(currentAt: string | null | undefined, incomingAt: string | null | undefined, currentValue: string | undefined, incomingValue: string | undefined) {
  return chooseValue(currentAt, incomingAt, currentValue, incomingValue) ?? undefined;
}

function serverKey(username: string | null | undefined, host: string, port: number) {
  return `${username ?? ""}@${host}:${port}`;
}

function splitShell(value: string) {
  const tokens: string[] = [];
  let current = "";
  let quote: string | null = null;
  for (let index = 0; index < value.length; index += 1) {
    const char = value[index] ?? "";
    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }
    if (char === "'" || char === '"' || char === "`") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += char;
  }
  if (current) tokens.push(current);
  return tokens;
}
