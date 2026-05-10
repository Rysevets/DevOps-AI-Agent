import type { ProjectInventoryRecord, ServerInventoryRecord, SessionRecord } from "./api";
import { describeActiveTarget } from "./activeTarget";
import { resolveProjectForSession, resolveServerForSession } from "./inventoryLinks";

export function sessionChatHref(session: SessionRecord | null | undefined, prompt?: string) {
  const params = new URLSearchParams();
  if (session?.id) params.set("session", session.id);
  if (session?.project_id) params.set("project", session.project_id);
  if (prompt?.trim()) params.set("prefill", prompt.trim());
  const query = params.toString();
  return query ? `/chat?${query}` : "/chat";
}

export function sessionProjectHref(session: SessionRecord | null | undefined, projects: ProjectInventoryRecord[]) {
  const project = resolveProjectForSession(session, projects);
  return project ? `/projects?project=${encodeURIComponent(project.id ?? project.repo_url ?? project.workspace_path ?? project.name)}` : null;
}

export function sessionServerHref(session: SessionRecord | null | undefined, servers: ServerInventoryRecord[]) {
  const server = resolveServerForSession(session, servers);
  return server ? `/servers?server=${encodeURIComponent(server.id ?? `${server.username ?? ""}@${server.host}:${server.port}`)}` : null;
}

export function buildSessionFollowupPrompt(session: SessionRecord | null | undefined, mode: "analyze_failure" | "verify_again") {
  const taskState = isRecord(session?.task_state) ? session.task_state : {};
  const activeTarget = describeActiveTarget(taskState);
  const environment = activeTarget.environment || activeTarget.name || "current target";
  const host = activeTarget.host || stringValue(taskState.target_host) || "server";
  const path = activeTarget.path || stringValue(taskState.target_path) || "working directory";
  if (mode === "verify_again") {
    return `Повторно проверь текущее состояние деплоя в окружении ${environment} на ${host} в ${path}. Выдай только полезную информацию для человека.`;
  }
  return `Проанализируй последнюю ошибку в окружении ${environment} на ${host} в ${path} и предложи следующий безопасный шаг без изменений на сервере.`;
}

function stringValue(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
