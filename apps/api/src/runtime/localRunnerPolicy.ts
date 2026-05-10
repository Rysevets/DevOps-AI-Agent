import { homedir } from "node:os";
import { isAbsolute, normalize, resolve, sep } from "node:path";
import { config } from "../config.js";

export type RuntimeMode = "observe" | "assist" | "operator" | "autonomous";

export interface WorkspaceRule {
  id: string;
  path: string;
  read: boolean;
  write: boolean | "approval_required";
  execute: boolean | "approval_required";
}

export interface CapabilityRule {
  enabled: boolean;
  allowedHosts?: string[];
}

export interface LocalRunnerPolicy {
  enabled: boolean;
  mode: RuntimeMode;
  runAsUser: string;
  workspaces: WorkspaceRule[];
  capabilities: Record<string, CapabilityRule>;
  rawSecretOutput: "never";
}

export interface GuardDecision {
  allowed: boolean;
  reason: string;
  workspace?: WorkspaceRule;
}

const defaultUser = process.env.USER ?? "operator";

export function buildLocalRunnerPolicy(): LocalRunnerPolicy {
  const workspacePaths = splitEnv(process.env.AGENT_ALLOWED_WORKSPACES).map(expandHome);
  const workspaces = (workspacePaths.length > 0 ? workspacePaths : [config.agentWorkspace, process.cwd()]).map((path, index) => ({
    id: index === 0 ? "default" : `workspace-${index + 1}`,
    path: normalize(resolve(path)),
    read: true,
    write: "approval_required" as const,
    execute: "approval_required" as const
  }));

  const enabledCapabilities = new Set(splitEnv(process.env.AGENT_ENABLED_CAPABILITIES, ["shell", "filesystem", "git", "docker", "logs", "security_audit", "cicd_generator", "systemd", "nginx"]));
  const sshHosts = splitEnv(process.env.AGENT_SSH_ALLOWED_HOSTS);

  return {
    enabled: process.env.LOCAL_RUNNER_ENABLED !== "false",
    mode: parseMode(process.env.LOCAL_RUNNER_MODE),
    runAsUser: process.env.LOCAL_RUNNER_RUN_AS_USER ?? defaultUser,
    workspaces,
    rawSecretOutput: "never",
    capabilities: {
      shell: { enabled: enabledCapabilities.has("shell") },
      filesystem: { enabled: enabledCapabilities.has("filesystem") },
      git: { enabled: enabledCapabilities.has("git") },
      docker: { enabled: enabledCapabilities.has("docker") },
      ssh: { enabled: enabledCapabilities.has("ssh"), allowedHosts: sshHosts },
      kubernetes: { enabled: enabledCapabilities.has("kubernetes") },
      jenkins: { enabled: enabledCapabilities.has("jenkins") },
      logs: { enabled: enabledCapabilities.has("logs") },
      security_audit: { enabled: enabledCapabilities.has("security_audit") },
      package_manager: { enabled: enabledCapabilities.has("package_manager") },
      systemd: { enabled: enabledCapabilities.has("systemd") },
      nginx: { enabled: enabledCapabilities.has("nginx") },
      cicd_generator: { enabled: enabledCapabilities.has("cicd_generator") },
      computer_use: { enabled: enabledCapabilities.has("computer_use") },
      desktop_use: { enabled: enabledCapabilities.has("desktop_use") }
    }
  };
}

export function guardCapability(policy: LocalRunnerPolicy, capability: string): GuardDecision {
  if (!policy.enabled) return { allowed: false, reason: "Local runner is disabled" };
  if (policy.mode === "observe" && !["filesystem", "git", "docker", "logs", "security_audit", "cicd_generator", "shell", "computer_use", "desktop_use"].includes(capability)) {
    return { allowed: false, reason: `Capability ${capability} is not available in observe mode` };
  }
  const rule = policy.capabilities[capability];
  if (!rule?.enabled) return { allowed: false, reason: `Capability ${capability} is disabled by local runner policy` };
  return { allowed: true, reason: "Capability allowed" };
}

export function guardWorkspace(policy: LocalRunnerPolicy, path: string, access: "read" | "write" | "execute"): GuardDecision {
  const resolvedPath = normalize(resolve(path));
  const workspace = policy.workspaces.find((item) => isPathInside(resolvedPath, item.path));
  if (!workspace) return { allowed: false, reason: `Path is outside allowed workspaces: ${resolvedPath}` };
  const rule = workspace[access];
  if (rule === false) return { allowed: false, reason: `${access} is disabled for workspace ${workspace.id}`, workspace };
  return { allowed: true, reason: `${access} allowed for workspace ${workspace.id}`, workspace };
}

export function guardCommandPaths(policy: LocalRunnerPolicy, command: string): GuardDecision {
  const paths = extractAbsolutePaths(command);
  for (const path of paths) {
    const decision = guardWorkspace(policy, path, "read");
    if (!decision.allowed) return { allowed: false, reason: `Command references path outside allowed workspaces: ${path}` };
  }
  return { allowed: true, reason: "Command paths are inside allowed workspaces" };
}

export function guardSshHost(policy: LocalRunnerPolicy, host: string): GuardDecision {
  const capability = guardCapability(policy, "ssh");
  if (!capability.allowed) return capability;
  const allowedHosts = policy.capabilities.ssh?.allowedHosts ?? [];
  if (allowedHosts.length === 0) return { allowed: false, reason: "SSH has no allowed hosts configured" };
  const normalizedHost = normalizeSshHost(host);
  const allowed = allowedHosts.map(normalizeSshHost);
  if (!allowed.some((pattern) => hostMatches(pattern, normalizedHost))) return { allowed: false, reason: `SSH host is outside allowlist: ${normalizedHost}` };
  return { allowed: true, reason: "SSH host allowed" };
}

export function sanitizePolicy(policy: LocalRunnerPolicy) {
  return policy;
}

function splitEnv(value: string | undefined, fallback: string[] = []) {
  if (!value) return fallback;
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

function expandHome(path: string) {
  return path === "~" || path.startsWith("~/") ? path.replace("~", homedir()) : path;
}

function parseMode(value: string | undefined): RuntimeMode {
  if (value === "observe" || value === "assist" || value === "operator" || value === "autonomous") return value;
  return "assist";
}

function normalizeSshHost(value: string) {
  const withoutUser = value.trim().replace(/^[^@\s]+@/, "");
  return withoutUser.replace(/:\d+$/, "");
}

function hostMatches(pattern: string, host: string) {
  if (pattern === "*") return true;
  if (pattern === host) return true;
  if (!pattern.includes("*")) return false;
  const escaped = pattern.split("*").map(escapeRegExp).join(".*");
  return new RegExp(`^${escaped}$`, "i").test(host);
}

function escapeRegExp(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isPathInside(child: string, parent: string) {
  const normalizedParent = normalize(isAbsolute(parent) ? parent : resolve(parent));
  return child === normalizedParent || child.startsWith(normalizedParent.endsWith(sep) ? normalizedParent : `${normalizedParent}${sep}`);
}

function extractAbsolutePaths(command: string) {
  const matches = command.match(/(?:^|\s)(\/[^\s'"`;&|<>]+)/g) ?? [];
  return matches.map((match) => match.trim()).filter((path) => path !== "/" && !path.startsWith("/dev/null"));
}
