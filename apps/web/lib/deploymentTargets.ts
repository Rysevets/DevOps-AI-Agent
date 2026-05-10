import type { ProjectInventoryRecord, ServerInventoryRecord } from "./api";

export interface DeploymentTargetDraft {
  id: string;
  name: string;
  environment: string;
  serverId: string;
  host: string;
  installDir: string;
  url: string;
}

export function deriveDeploymentTargets(
  project: ProjectInventoryRecord | null,
  relatedServers: ServerInventoryRecord[],
  primaryServer: ServerInventoryRecord | null
) {
  const storedTargets = normalizeStoredTargets(project?.deployment_profile, relatedServers);
  const seen = new Set(storedTargets.map((target) => deploymentTargetKey(target)));
  const inferred = relatedServers
    .map((server) => inferTargetFromServer(server, project))
    .filter((target): target is DeploymentTargetDraft => Boolean(target))
    .filter((target) => {
      const key = deploymentTargetKey(target);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });

  if (storedTargets.length > 0) return [...storedTargets, ...inferred];
  if (inferred.length > 0) return inferred;

  if (project) {
    const fallbackHost = normalizeHost(project.target_host) || normalizeHost(primaryServer?.host) || "";
    const fallbackPath = project.target_path ?? project.workspace_path ?? "";
    if (fallbackHost || fallbackPath) {
      return [
        {
          id: "primary",
          name: "primary",
          environment: inferEnvironment(project.stack ?? project.workflow_kind ?? ""),
          serverId: primaryServer ? serverIdentity(primaryServer) : "",
          host: fallbackHost,
          installDir: fallbackPath,
          url: project.runbook_url ?? ""
        }
      ];
    }
  }

  return [];
}

export function buildDeploymentProfile(existingProfile: Record<string, unknown> | null | undefined, targets: DeploymentTargetDraft[]) {
  return {
    ...(existingProfile ?? {}),
    targets: targets
      .map((target) => ({
        id: target.id || deploymentTargetKey(target),
        name: target.name.trim() || target.environment.trim() || "target",
        environment: target.environment.trim() || "custom",
        serverId: target.serverId.trim() || null,
        host: normalizeHost(target.host) || null,
        installDir: target.installDir.trim() || null,
        url: target.url.trim() || null
      }))
      .filter((target) => target.host || target.installDir || target.serverId)
  };
}

export function targetQuickPrompt(project: ProjectInventoryRecord, target: DeploymentTargetDraft, template: string) {
  const projectRef = project.repo_url ?? project.name;
  const hostRef = target.host || project.target_host || "";
  const installDir = target.installDir || project.target_path || project.workspace_path || "";
  const environment = target.environment || "target";
  return template
    .replaceAll("TARGET", projectRef)
    .replaceAll("HOST", hostRef)
    .replaceAll("INSTALL_DIR", installDir)
    .replaceAll("ENVIRONMENT", environment);
}

export function targetDisplayName(target: DeploymentTargetDraft) {
  return [target.environment || "target", target.name || target.host].filter(Boolean).join(" · ");
}

function normalizeStoredTargets(profile: Record<string, unknown> | null | undefined, relatedServers: ServerInventoryRecord[]) {
  const rawTargets = Array.isArray(profile?.targets) ? profile.targets : [];
  return rawTargets.flatMap((item, index) => {
    if (!item || typeof item !== "object") return [];
    const record = item as Record<string, unknown>;
    const serverId = stringValue(record.serverId) ?? "";
    const linkedServer = serverId ? relatedServers.find((server) => serverIdentity(server) === serverId || server.id === serverId) ?? null : null;
    const host = normalizeHost(stringValue(record.host)) || normalizeHost(linkedServer?.host) || "";
    const installDir = stringValue(record.installDir) ?? "";
    const target: DeploymentTargetDraft = {
      id: stringValue(record.id) ?? `target-${index + 1}`,
      name: stringValue(record.name) ?? stringValue(record.environment) ?? linkedServer?.name ?? `target-${index + 1}`,
      environment: stringValue(record.environment) ?? inferEnvironment((linkedServer?.tags ?? []).join(" ")) ?? "custom",
      serverId: linkedServer ? serverIdentity(linkedServer) : serverId,
      host,
      installDir,
      url: stringValue(record.url) ?? ""
    };
    return target.host || target.installDir || target.serverId ? [target] : [];
  });
}

function inferTargetFromServer(server: ServerInventoryRecord, project: ProjectInventoryRecord | null) {
  const host = normalizeHost(server.host);
  if (!host) return null;
  return {
    id: serverIdentity(server),
    name: server.name,
    environment: inferEnvironment((server.tags ?? []).join(" ")) ?? inferEnvironment(project?.stack ?? "") ?? "target",
    serverId: serverIdentity(server),
    host,
    installDir: project?.target_path ?? project?.workspace_path ?? "",
    url: project?.runbook_url ?? ""
  };
}

function deploymentTargetKey(target: DeploymentTargetDraft) {
  const host = normalizeHost(target.host);
  const location = target.installDir.trim();
  return `${host || target.serverId}|${location}|${target.environment}`;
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

function normalizeHost(value?: string | null) {
  if (!value) return "";
  const clean = value.trim();
  const withoutUser = clean.includes("@") ? clean.slice(clean.lastIndexOf("@") + 1) : clean;
  return withoutUser.replace(/:\d+$/, "").replace(/[.,;!?]+$/g, "");
}

function serverIdentity(server: ServerInventoryRecord | null) {
  if (!server) return "";
  return server.id ?? `${server.username ?? ""}@${server.host}:${server.port}`;
}

function stringValue(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}
