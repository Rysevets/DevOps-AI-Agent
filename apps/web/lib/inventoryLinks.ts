import type { ProjectInventoryRecord, ServerInventoryRecord, SessionRecord } from "./api";

export function resolveLinkedProjectForServer(server: ServerInventoryRecord | null, projects: ProjectInventoryRecord[]) {
  if (!server?.project_id) return null;
  return projects.find((project) => project.id === server.project_id) ?? null;
}

export function resolveRelatedServersForProject(project: ProjectInventoryRecord | null, servers: ServerInventoryRecord[]) {
  if (!project) return [];
  const direct = project.id ? servers.filter((server) => server.project_id === project.id) : [];
  if (direct.length > 0) return sortServers(direct);

  const targetHost = normalizeHost(project.target_host);
  if (!targetHost) return [];
  return sortServers(servers.filter((server) => normalizeHost(server.host) === targetHost));
}

export function resolvePrimaryServerForProject(project: ProjectInventoryRecord | null, servers: ServerInventoryRecord[]) {
  return resolveRelatedServersForProject(project, servers)[0] ?? null;
}

export function resolveProjectForSession(session: SessionRecord | null | undefined, projects: ProjectInventoryRecord[]) {
  if (!session) return null;
  if (session.project_id) {
    const direct = projects.find((project) => project.id === session.project_id);
    if (direct) return direct;
  }
  const taskState = isRecord(session.task_state) ? session.task_state : {};
  const targetHost = normalizeHost(stringValue(taskState.active_target_host) || stringValue(taskState.target_host));
  const targetPath = normalizePath(stringValue(taskState.active_target_path) || stringValue(taskState.target_path));
  return (
    projects.find((project) => {
      const projectHost = normalizeHost(project.target_host);
      const projectPath = normalizePath(project.target_path ?? project.workspace_path ?? "");
      if (targetHost && projectHost && targetHost === projectHost) {
        if (!targetPath || !projectPath) return true;
        return targetPath === projectPath;
      }
      return false;
    }) ?? null
  );
}

export function resolveServerForSession(session: SessionRecord | null | undefined, servers: ServerInventoryRecord[]) {
  if (!session) return null;
  const taskState = isRecord(session.task_state) ? session.task_state : {};
  const targetHost = normalizeHost(stringValue(taskState.active_target_host) || stringValue(taskState.target_host));
  if (!targetHost) return null;
  return (
    sortServers(servers).find((server) => normalizeHost(server.host) === targetHost) ?? null
  );
}

function sortServers(servers: ServerInventoryRecord[]) {
  return [...servers].sort((left, right) => {
    const leftTime = Date.parse(String(left.last_audit_at ?? left.latest_command_at ?? left.created_at ?? "")) || 0;
    const rightTime = Date.parse(String(right.last_audit_at ?? right.latest_command_at ?? right.created_at ?? "")) || 0;
    return rightTime - leftTime || left.name.localeCompare(right.name);
  });
}

function normalizeHost(value?: string | null) {
  if (!value) return "";
  const clean = value.trim();
  const withoutUser = clean.includes("@") ? clean.slice(clean.lastIndexOf("@") + 1) : clean;
  return withoutUser.replace(/:\d+$/, "").replace(/[.,;!?]+$/g, "").toLowerCase();
}

function normalizePath(value?: string | null) {
  if (!value) return "";
  return value.trim().replace(/\/+$/, "");
}

function stringValue(value: unknown) {
  return typeof value === "string" ? value : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
