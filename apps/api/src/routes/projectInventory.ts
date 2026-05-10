export interface StoredProjectRow {
  id: string;
  owner_id?: string | null;
  name: string;
  repo_url?: string | null;
  default_branch?: string | null;
  stack?: string | null;
  deployment_profile?: Record<string, unknown> | null;
  memory_summary?: string | null;
  workspace_path?: string | null;
  metadata?: Record<string, unknown> | null;
  created_at?: Date | string | null;
}

export interface ProjectSessionEvidence {
  session_id: string;
  title?: string | null;
  updated_at?: Date | string | null;
  task_state?: Record<string, unknown> | null;
}

export interface ProjectMemoryEvidence {
  project_id?: string | null;
  session_id?: string | null;
  kind: string;
  content: string;
  metadata?: Record<string, unknown> | null;
  created_at?: Date | string | null;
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

export function buildProjectInventory(
  stored: StoredProjectRow[],
  sessions: ProjectSessionEvidence[],
  memories: ProjectMemoryEvidence[]
) {
  const byKey = new Map<string, ProjectInventoryRecord>();

  for (const item of stored) {
    const key = projectKey(item.id, item.name, item.repo_url ?? null, item.workspace_path ?? null);
    byKey.set(key, {
      id: item.id,
      owner_id: item.owner_id ?? null,
      name: item.name,
      repo_url: item.repo_url ?? null,
      default_branch: item.default_branch ?? null,
      stack: item.stack ?? null,
      deployment_profile: item.deployment_profile ?? {},
      memory_summary: item.memory_summary ?? null,
      workspace_path: item.workspace_path ?? null,
      metadata: item.metadata ?? {},
      created_at: normalizeDate(item.created_at),
      source: "stored"
    });
  }

  for (const memory of memories) {
    const hint = inferProjectHintFromMemory(memory);
    if (!hint) continue;
    const key = projectKey(memory.project_id ?? null, hint.name, hint.repoUrl, hint.workspacePath);
    const current = byKey.get(key);
    const merged: ProjectInventoryRecord = {
      id: current?.id ?? memory.project_id ?? undefined,
      owner_id: current?.owner_id ?? null,
      name: current?.name ?? hint.name,
      repo_url: current?.repo_url ?? hint.repoUrl ?? null,
      default_branch: current?.default_branch ?? null,
      stack: current?.stack ?? hint.stack ?? null,
      deployment_profile: current?.deployment_profile ?? {},
      memory_summary: current?.memory_summary ?? compact(memory.content, 500),
      workspace_path: current?.workspace_path ?? hint.workspacePath ?? null,
      metadata: { ...(current?.metadata ?? {}), ...(memory.metadata ?? {}) },
      created_at: current?.created_at ?? normalizeDate(memory.created_at),
      source: current ? "stored+discovered" : "discovered",
      latest_session_id: current?.latest_session_id ?? memory.session_id ?? null,
      latest_activity_at: newest(current?.latest_activity_at, normalizeDate(memory.created_at)),
      workflow_kind: current?.workflow_kind ?? (typeof memory.metadata?.deployKind === "string" ? memory.metadata.deployKind : null),
      workflow_title: current?.workflow_title ?? null,
      target_host: current?.target_host ?? normalizeTargetHost(stringValue(memory.metadata?.host)) ?? null,
      target_path: current?.target_path ?? normalizeWorkspacePath(stringValue(memory.metadata?.installDir)) ?? null,
      latest_task_state: current?.latest_task_state ?? null,
      runbook_status: current?.runbook_status ?? stringValue(memory.metadata?.status) ?? null,
      runbook_url: current?.runbook_url ?? stringValue(memory.metadata?.url) ?? null
    };
    byKey.set(key, merged);
  }

  for (const session of sessions) {
    const hint = inferProjectHintFromSession(session);
    if (!hint) continue;
    const key = projectKey(null, hint.name, hint.repoUrl, hint.workspacePath);
    const current = byKey.get(key);
    const updatedAt = normalizeDate(session.updated_at);
    const merged: ProjectInventoryRecord = {
      id: current?.id,
      owner_id: current?.owner_id ?? null,
      name: current?.name ?? hint.name,
      repo_url: current?.repo_url ?? hint.repoUrl ?? null,
      default_branch: current?.default_branch ?? null,
      stack: current?.stack ?? hint.stack ?? null,
      deployment_profile: current?.deployment_profile ?? {},
      memory_summary: current?.memory_summary ?? null,
      workspace_path: current?.workspace_path ?? hint.workspacePath ?? null,
      metadata: current?.metadata ?? {},
      created_at: current?.created_at ?? null,
      source: current ? "stored+discovered" : "discovered",
      latest_session_id: chooseValue(current?.latest_activity_at, updatedAt, current?.latest_session_id, session.session_id) ?? null,
      latest_activity_at: newest(current?.latest_activity_at, updatedAt),
      workflow_kind: chooseValue(current?.latest_activity_at, updatedAt, current?.workflow_kind, stringValue(session.task_state?.workflow_kind)) ?? null,
      workflow_title: chooseValue(current?.latest_activity_at, updatedAt, current?.workflow_title, stringValue(session.task_state?.workflow_title)) ?? null,
      target_host: chooseValue(current?.latest_activity_at, updatedAt, current?.target_host, normalizeTargetHost(stringValue(session.task_state?.target_host))) ?? null,
      target_path: chooseValue(current?.latest_activity_at, updatedAt, current?.target_path, normalizeWorkspacePath(stringValue(session.task_state?.target_path))) ?? null,
      latest_task_state: chooseValue(current?.latest_activity_at, updatedAt, current?.latest_task_state ?? null, session.task_state ?? null) ?? null,
      runbook_status: current?.runbook_status ?? null,
      runbook_url: current?.runbook_url ?? null
    };
    byKey.set(key, merged);
  }

  return dedupeProjects([...byKey.values()]).sort((left, right) => {
    const leftTime = Date.parse(String(left.latest_activity_at ?? left.created_at ?? "")) || 0;
    const rightTime = Date.parse(String(right.latest_activity_at ?? right.created_at ?? "")) || 0;
    return rightTime - leftTime || left.name.localeCompare(right.name);
  });
}

function inferProjectHintFromMemory(memory: ProjectMemoryEvidence) {
  const metadata = memory.metadata ?? {};
  const repoUrl = stringValue(metadata.repoUrl);
  const workspacePath = normalizeWorkspacePath(stringValue(metadata.installDir) || stringValue(metadata.workspacePath));
  const stack = inferStack(memory.kind, metadata, memory.content);
  const name =
    stringValue(metadata.app) ||
    repoName(repoUrl) ||
    pathName(workspacePath) ||
    (memory.kind === "deployment_runbook" ? titleName(memory.content) : null) ||
    null;
  if (!name) return null;
  return { name, repoUrl: repoUrl || null, workspacePath: workspacePath || null, stack };
}

function inferProjectHintFromSession(session: ProjectSessionEvidence) {
  const taskState = session.task_state ?? {};
  const targetPath = normalizeWorkspacePath(stringValue(taskState.target_path));
  const workflowKind = stringValue(taskState.workflow_kind);
  const workflowTitle = stringValue(taskState.workflow_title);
  const name =
    pathName(targetPath) ||
    titleName(session.title) ||
    (workflowKind === "gitlab" ? "gitlab" : null) ||
    null;
  if (!name) return null;
  return {
    name,
    repoUrl: null,
    workspacePath: targetPath || null,
    stack: inferSessionStack(workflowKind, workflowTitle)
  };
}

function inferStack(kind: string, metadata: Record<string, unknown>, content: string) {
  const deployKind = stringValue(metadata.deployKind);
  if (deployKind === "gitlab_deploy") return "gitlab";
  if (deployKind === "docker_app_deploy") return "docker";
  const lower = `${kind}\n${content}`.toLowerCase();
  if (/gitlab/.test(lower)) return "gitlab";
  if (/docker|compose/.test(lower)) return "docker";
  return null;
}

function inferSessionStack(workflowKind?: string | null, workflowTitle?: string | null) {
  const lower = `${workflowKind ?? ""}\n${workflowTitle ?? ""}`.toLowerCase();
  if (/gitlab/.test(lower)) return "gitlab";
  if (/docker/.test(lower) || /deploy/.test(lower)) return "docker";
  return null;
}

function titleName(value?: string | null) {
  if (!value) return null;
  const firstLine = value.split(/\r?\n/).find((line) => line.trim()) ?? value;
  const clean = firstLine.replace(/^deployment runbook:\s*/i, "").trim();
  if (!clean) return null;
  return sanitizeName(clean.split(/\s+/).slice(0, 4).join("-"));
}

function pathName(value?: string | null) {
  if (!value) return null;
  const clean = value.replace(/\/+$/, "").split("/").filter(Boolean).at(-1);
  if (!clean || ["srv", "opt", "var", "home", "tmp", "etc", "source", "app"].includes(clean.toLowerCase())) return null;
  return sanitizeName(clean);
}

function repoName(repoUrl?: string | null) {
  if (!repoUrl) return null;
  const clean = repoUrl.replace(/\.git$/i, "").split(/[/:]/).filter(Boolean).at(-1);
  return clean ? sanitizeName(clean) : null;
}

function sanitizeName(value: string) {
  const clean = value.toLowerCase().replace(/[^a-z0-9_.-]+/g, "-").replace(/^-+|-+$/g, "");
  if (!clean) return null;
  if (["devops-session", "operation-timeline", "app-deployment", "gitlab-deployment", "ssh-audit-timeline", "deployment", "local-mvp-session"].includes(clean)) return null;
  if (/-session$/.test(clean)) return null;
  if (clean.length < 2) return null;
  return clean;
}

function dedupeProjects(records: ProjectInventoryRecord[]) {
  const byKey = new Map<string, ProjectInventoryRecord>();
  const semanticKeys = new Map<string, string>();
  for (const record of records) {
    const semanticKey = projectSemanticKey(record);
    const compatibleKey = findCompatibleProjectKey(record, byKey, semanticKeys);
    const key = record.id ?? compatibleKey ?? semanticKeys.get(semanticKey) ?? `${record.name}|${record.repo_url ?? ""}|${normalizeTargetHost(record.target_host) ?? ""}|${record.stack ?? ""}`;
    const current = byKey.get(key);
    if (!current) {
      byKey.set(key, record);
      semanticKeys.set(semanticKey, key);
      continue;
    }
    const merged: ProjectInventoryRecord = {
      ...current,
      id: current.id ?? record.id,
      owner_id: current.owner_id ?? record.owner_id ?? null,
      repo_url: current.repo_url ?? record.repo_url ?? null,
      default_branch: current.default_branch ?? record.default_branch ?? null,
      stack: current.stack ?? record.stack ?? null,
      deployment_profile: { ...(record.deployment_profile ?? {}), ...(current.deployment_profile ?? {}) },
      memory_summary: current.memory_summary ?? record.memory_summary ?? null,
      workspace_path: preferMoreSpecificPath(current.workspace_path, record.workspace_path),
      metadata: { ...(record.metadata ?? {}), ...(current.metadata ?? {}) },
      created_at: current.created_at ?? record.created_at ?? null,
      source: mergeSource(current.source, record.source),
      latest_session_id: chooseValue(current.latest_activity_at, record.latest_activity_at, current.latest_session_id, record.latest_session_id) ?? null,
      latest_activity_at: newest(current.latest_activity_at, record.latest_activity_at),
      workflow_kind: chooseValue(current.latest_activity_at, record.latest_activity_at, current.workflow_kind, record.workflow_kind) ?? null,
      workflow_title: chooseValue(current.latest_activity_at, record.latest_activity_at, current.workflow_title, record.workflow_title) ?? null,
      target_host: current.target_host ?? record.target_host ?? null,
      target_path: preferMoreSpecificPath(current.target_path, record.target_path),
      latest_task_state: chooseValue(current.latest_activity_at, record.latest_activity_at, current.latest_task_state ?? null, record.latest_task_state ?? null) ?? null,
      runbook_status: chooseValue(current.latest_activity_at, record.latest_activity_at, current.runbook_status, record.runbook_status) ?? null,
      runbook_url: current.runbook_url ?? record.runbook_url ?? null
    };
    byKey.set(key, merged);
    semanticKeys.set(semanticKey, key);
  }
  return [...byKey.values()];
}

function normalizeWorkspacePath(value?: string | null) {
  if (!value) return null;
  const clean = value.trim().replace(/\/+$/, "") || "/";
  const leaf = clean.split("/").filter(Boolean).at(-1)?.toLowerCase() ?? "";
  if (clean === "/" || ["srv", "opt", "var", "home", "tmp", "etc"].includes(leaf)) return null;
  return clean;
}

function normalizeTargetHost(value?: string | null) {
  if (!value) return null;
  const clean = value.trim().replace(/^['"`]|['"`]$/g, "");
  const withoutUser = clean.includes("@") ? clean.slice(clean.lastIndexOf("@") + 1) : clean;
  const host = withoutUser.replace(/:\d+$/, "").replace(/[.,;!?]+$/g, "");
  return host || null;
}

function preferMoreSpecificPath(current?: string | null, incoming?: string | null) {
  if (!current) return incoming ?? null;
  if (!incoming) return current;
  return incoming.length > current.length ? incoming : current;
}

function mergeSource(left: ProjectInventoryRecord["source"], right: ProjectInventoryRecord["source"]): ProjectInventoryRecord["source"] {
  return left === right ? left : "stored+discovered";
}

function projectSemanticKey(record: ProjectInventoryRecord) {
  return [
    record.repo_url ?? "",
    record.name,
    normalizeTargetHost(record.target_host) ?? "",
    normalizeWorkspacePath(record.target_path) ?? normalizeWorkspacePath(record.workspace_path) ?? "",
    record.stack ?? ""
  ].join("|");
}

function findCompatibleProjectKey(
  record: ProjectInventoryRecord,
  byKey: Map<string, ProjectInventoryRecord>,
  semanticKeys: Map<string, string>
) {
  const relaxedKeys = [
    [record.repo_url ?? "", record.name, normalizeWorkspacePath(record.target_path) ?? normalizeWorkspacePath(record.workspace_path) ?? "", record.stack ?? ""].join("|"),
    [record.name, normalizeTargetHost(record.target_host) ?? "", record.stack ?? ""].join("|"),
    [record.name, normalizeWorkspacePath(record.target_path) ?? normalizeWorkspacePath(record.workspace_path) ?? "", record.stack ?? ""].join("|")
  ];
  for (const relaxedKey of relaxedKeys) {
    const direct = semanticKeys.get(relaxedKey);
    if (direct) return direct;
  }
  for (const [key, current] of byKey.entries()) {
    if (!sameName(record, current)) continue;
    if ((record.repo_url && current.repo_url && record.repo_url === current.repo_url) || samePath(record, current) || sameHost(record, current)) return key;
  }
  return null;
}

function sameName(left: ProjectInventoryRecord, right: ProjectInventoryRecord) {
  return left.name === right.name && (left.stack ?? "") === (right.stack ?? "");
}

function samePath(left: ProjectInventoryRecord, right: ProjectInventoryRecord) {
  const leftPath = normalizeWorkspacePath(left.target_path) ?? normalizeWorkspacePath(left.workspace_path);
  const rightPath = normalizeWorkspacePath(right.target_path) ?? normalizeWorkspacePath(right.workspace_path);
  return Boolean(leftPath && rightPath && leftPath === rightPath);
}

function sameHost(left: ProjectInventoryRecord, right: ProjectInventoryRecord) {
  const leftHost = normalizeTargetHost(left.target_host);
  const rightHost = normalizeTargetHost(right.target_host);
  return Boolean(leftHost && rightHost && leftHost === rightHost);
}

function compact(value: string, limit: number) {
  return value.length > limit ? `${value.slice(0, limit)}...` : value;
}

function projectKey(id?: string | null, name?: string | null, repoUrl?: string | null, workspacePath?: string | null) {
  return id || repoUrl || workspacePath || name || cryptoFallback(name, repoUrl, workspacePath);
}

function cryptoFallback(name?: string | null, repoUrl?: string | null, workspacePath?: string | null) {
  return `${name ?? ""}|${repoUrl ?? ""}|${workspacePath ?? ""}`;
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

function normalizeDate(value?: Date | string | null) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function stringValue(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
