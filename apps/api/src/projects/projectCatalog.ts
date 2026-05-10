import { query } from "../db/pool.js";

export interface ProjectTargetProfile {
  id?: string | null;
  name?: string | null;
  environment?: string | null;
  serverId?: string | null;
  host?: string | null;
  installDir?: string | null;
  url?: string | null;
}

export interface ProjectProfileRecord {
  id: string;
  owner_id: string | null;
  name: string;
  repo_url: string | null;
  default_branch: string | null;
  stack: string | null;
  deployment_profile: Record<string, unknown> | null;
  memory_summary: string | null;
  workspace_path: string | null;
  metadata: Record<string, unknown> | null;
}

export class ProjectCatalog {
  async getProject(userId: string, projectId: string) {
    const result = await query<ProjectProfileRecord>(
      `SELECT id, owner_id, name, repo_url, default_branch, stack, deployment_profile, memory_summary, workspace_path, metadata
       FROM projects
       WHERE id = $1 AND owner_id = $2
       LIMIT 1`,
      [projectId, userId]
    ).catch(() => ({ rows: [] as ProjectProfileRecord[] }));
    return result.rows[0] ?? null;
  }

  parseTargets(project: ProjectProfileRecord | null) {
    const rawTargets = Array.isArray(project?.deployment_profile?.targets) ? project?.deployment_profile?.targets : [];
    return rawTargets.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const record = item as Record<string, unknown>;
      const target: ProjectTargetProfile = {
        id: stringValue(record.id),
        name: stringValue(record.name),
        environment: stringValue(record.environment),
        serverId: stringValue(record.serverId),
        host: normalizeHost(stringValue(record.host)),
        installDir: normalizePath(stringValue(record.installDir)),
        url: stringValue(record.url)
      };
      return target.host || target.installDir || target.serverId ? [target] : [];
    });
  }
}

function stringValue(value: unknown) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function normalizeHost(value?: string | null) {
  if (!value) return null;
  const clean = value.trim();
  const withoutUser = clean.includes("@") ? clean.slice(clean.lastIndexOf("@") + 1) : clean;
  return withoutUser.replace(/:\d+$/, "").replace(/[.,;!?]+$/g, "") || null;
}

function normalizePath(value?: string | null) {
  if (!value) return null;
  const clean = value.trim().replace(/\/+$/, "");
  return clean || null;
}
