import type { ProjectInventoryRecord, ServerInventoryRecord } from "./api";
import { type DeploymentTargetDraft, targetQuickPrompt } from "./deploymentTargets";

export interface ActionCenterItem {
  label: string;
  prompt: string;
}

export function buildProjectTargetPlaybooks(project: ProjectInventoryRecord, target: DeploymentTargetDraft): ActionCenterItem[] {
  const templates: Array<[string, string]> = isGitLabProject(project)
    ? [
        ["Предпроверка", "Сделай read-only preflight для GitLab проекта TARGET в окружении ENVIRONMENT на сервере HOST в INSTALL_DIR. Проверь Docker, compose, место на диске, порты и существующие GitLab-объекты. Ничего не меняй."],
        ["Проверка", "Проверь текущее состояние GitLab проекта TARGET в окружении ENVIRONMENT на сервере HOST в INSTALL_DIR. Выдай только полезную информацию для человека."],
        ["План деплоя", "Подготовь безопасный план деплоя GitLab проекта TARGET в окружении ENVIRONMENT на сервере HOST в INSTALL_DIR. Сначала только plan, approvals и verify steps, без изменений."],
        ["План rollback", "Подготовь rollback plan для GitLab проекта TARGET в окружении ENVIRONMENT на сервере HOST в INSTALL_DIR. Только план и проверки, без destructive действий."],
        ["Post-deploy аудит", "Сделай post-deploy аудит GitLab проекта TARGET в окружении ENVIRONMENT на сервере HOST в INSTALL_DIR: health, readiness, логи, failed units и риски."]
      ]
    : [
        ["Предпроверка", "Сделай read-only preflight для проекта TARGET в окружении ENVIRONMENT на сервере HOST в INSTALL_DIR. Проверь Docker, compose, место на диске, порты и текущее состояние окружения. Ничего не меняй."],
        ["Проверка", "Проверь текущее состояние деплоя проекта TARGET в окружении ENVIRONMENT на сервере HOST в INSTALL_DIR. Выдай только полезную информацию для человека."],
        ["План деплоя", "Подготовь безопасный план деплоя проекта TARGET в окружении ENVIRONMENT на сервере HOST в INSTALL_DIR. Сначала только plan, approvals и verify steps, без изменений."],
        ["План rollback", "Подготовь rollback plan для проекта TARGET в окружении ENVIRONMENT на сервере HOST в INSTALL_DIR. Только план и проверки, без destructive действий."],
        ["Post-deploy аудит", "Сделай post-deploy аудит проекта TARGET в окружении ENVIRONMENT на сервере HOST в INSTALL_DIR: health, readiness, логи, failed units и риски."]
      ];
  return templates.map(([label, template]) => ({
    label,
    prompt: targetQuickPrompt(project, target, template)
  }));
}

export function buildServerPlaybooks(
  server: ServerInventoryRecord,
  linkedProject: ProjectInventoryRecord | null,
  activeTarget: { environment?: string; host?: string; path?: string }
): ActionCenterItem[] {
  const target = {
    id: server.id ?? `${server.host}:${server.port}`,
    name: linkedProject?.name ?? server.name,
    environment: activeTarget.environment || inferEnvironment((server.tags ?? []).join(" ")) || "target",
    serverId: server.id ?? "",
    host: activeTarget.host || server.host,
    installDir: activeTarget.path || linkedProject?.target_path || linkedProject?.workspace_path || "",
    url: linkedProject?.runbook_url ?? ""
  } satisfies DeploymentTargetDraft;
  const effectiveProject: ProjectInventoryRecord =
    linkedProject ??
    ({
      id: server.project_id ?? undefined,
      name: server.name,
      source: "discovered",
      target_host: server.host,
      target_path: target.installDir || undefined
    } satisfies ProjectInventoryRecord);

  return [
    {
      label: "Аудит",
      prompt: `Зайди на сервер ssh ${serverTarget(server)} и проведи аудит сервера, выдай только полезную информацию для человека.`
    },
    ...buildProjectTargetPlaybooks(effectiveProject, target)
  ];
}

function isGitLabProject(project: ProjectInventoryRecord) {
  const haystack = `${project.name} ${project.stack ?? ""}`.toLowerCase();
  return /gitlab/.test(haystack);
}

function inferEnvironment(value: string) {
  const lower = value.toLowerCase();
  if (/prod|production/.test(lower)) return "prod";
  if (/staging|stage/.test(lower)) return "staging";
  if (/dr|disaster/.test(lower)) return "dr";
  if (/qa|test/.test(lower)) return "qa";
  if (/dev|local/.test(lower)) return "dev";
  return "";
}

function serverTarget(server: ServerInventoryRecord) {
  return server.username ? `${server.username}@${server.host}${server.port !== 22 ? `:${server.port}` : ""}` : `${server.host}${server.port !== 22 ? `:${server.port}` : ""}`;
}
