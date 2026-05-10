import { buildPlaybookTaskState } from "../runtime/playbookRuntime.js";

type ToolPayload = {
  tool?: string;
  action?: string;
  command?: string;
  input?: Record<string, unknown>;
};

export interface WorkflowTaskStateInput {
  message?: string;
  status: string | null | undefined;
  commandRunId?: string;
  approvalId?: string;
  payload?: ToolPayload;
  output?: string;
}

type WorkflowKind = "gitlab" | "docker_app" | "ssh_audit" | "filesystem" | "deployment" | "execution";

export function buildWorkflowTaskState(input: WorkflowTaskStateInput) {
  const status = input.status ?? null;
  const payload = input.payload ?? {};
  const summaryKind = stringValue(payload.input?.summaryKind);
  const workflowKind = detectWorkflowKind(payload, summaryKind, input.message);
  const currentPhase = detectPhase({ workflowKind, summaryKind, status: status ?? "", action: payload.action, output: input.output, command: payload.command });
  const targetHost = stringValue(payload.input?.host) || extractHost(payload.command ?? "");
  const targetPath = extractTargetPath(payload);

  return {
    last_user_intent: input.message?.slice(0, 500) ?? null,
    last_tool_status: status,
    command_run_id: input.commandRunId ?? null,
    approval_id: input.approvalId ?? null,
    tool: payload.tool ?? null,
    action: payload.action ?? null,
    workflow_kind: workflowKind,
    workflow_title: workflowTitle(workflowKind),
    summary_kind: summaryKind || null,
    current_phase: currentPhase,
    target_host: targetHost || null,
    target_path: targetPath || null,
    ...buildPlaybookTaskState(payload),
    updated_at: new Date().toISOString()
  };
}

function detectWorkflowKind(payload: ToolPayload, summaryKind: string, message?: string): WorkflowKind {
  const command = payload.command ?? "";
  const haystack = [summaryKind, payload.tool ?? "", payload.action ?? "", command, message ?? ""].join("\n").toLowerCase();
  if (summaryKind.startsWith("gitlab_") || /gitlab/.test(haystack)) return "gitlab";
  if (summaryKind.startsWith("docker_app_") || /docker_app_|docker app|health path/.test(haystack)) return "docker_app";
  if (payload.tool === "ssh" && payload.action === "server_baseline_audit") return "ssh_audit";
  if (payload.tool === "filesystem") return "filesystem";
  if (/deploy|docker compose|docker-compose/.test(haystack)) return "deployment";
  return "execution";
}

function detectPhase(input: {
  workflowKind: WorkflowKind;
  summaryKind: string;
  status: string;
  action?: string;
  output?: string;
  command?: string;
}) {
  const status = input.status;
  const text = `${input.command ?? ""}\n${input.output ?? ""}`;

  if (status === "approval_required" || status === "waiting_approval") return "approval";
  if (status === "queued") return "queue";
  if (status === "running") {
    if (input.workflowKind === "gitlab" || input.workflowKind === "docker_app") return runningPhase(input.summaryKind, input.workflowKind);
    if (input.workflowKind === "ssh_audit") return "run";
    return "run";
  }
  if (["failed", "timed_out", "cancelled", "rejected", "expired", "error"].includes(status)) {
    return input.workflowKind === "gitlab" || input.workflowKind === "docker_app" ? runningPhase(input.summaryKind, input.workflowKind) : "finish";
  }
  if (["succeeded", "done", "executed", "ok"].includes(status)) {
    if (input.workflowKind === "gitlab") {
      if (input.summaryKind === "gitlab_preflight") return "preflight";
      if (input.summaryKind === "gitlab_deploy_plan") return "preflight";
      if (input.summaryKind === "gitlab_rollback_plan") return "verify";
      if (input.summaryKind === "gitlab_post_deploy_audit") return "verify";
      if (input.summaryKind === "gitlab_verify") return hasGitLabReady(text) ? "finish" : "verify";
      if (input.summaryKind === "gitlab_deploy") return hasGitLabReady(text) ? "finish" : "health_check";
      if (input.summaryKind === "gitlab_removal") return "finish";
    }
    if (input.workflowKind === "docker_app") {
      if (input.summaryKind === "docker_app_preflight") return "preflight";
      if (input.summaryKind === "docker_app_deploy_plan") return "preflight";
      if (input.summaryKind === "docker_app_rollback_plan") return "verify";
      if (input.summaryKind === "docker_app_post_deploy_audit") return "verify";
      if (input.summaryKind === "docker_app_verify") return hasDockerAppReady(text) ? "finish" : "verify";
      if (input.summaryKind === "docker_app_deploy") return hasDockerAppReady(text) ? "finish" : "health_check";
    }
    if (input.workflowKind === "ssh_audit") return "finish";
    return "finish";
  }
  return "observe";
}

function runningPhase(summaryKind: string, workflowKind: WorkflowKind) {
  if (workflowKind === "gitlab") {
    if (summaryKind === "gitlab_preflight") return "preflight";
    if (summaryKind === "gitlab_deploy_plan") return "preflight";
    if (summaryKind === "gitlab_verify") return "verify";
    if (summaryKind === "gitlab_rollback_plan") return "verify";
    if (summaryKind === "gitlab_post_deploy_audit") return "verify";
    if (summaryKind === "gitlab_removal") return "destructive_execute";
    return "compose_up";
  }
  if (workflowKind === "docker_app") {
    if (summaryKind === "docker_app_preflight") return "preflight";
    if (summaryKind === "docker_app_deploy_plan") return "preflight";
    if (summaryKind === "docker_app_verify") return "verify";
    if (summaryKind === "docker_app_rollback_plan") return "verify";
    if (summaryKind === "docker_app_post_deploy_audit") return "verify";
    return "compose_up";
  }
  return "run";
}

function workflowTitle(workflowKind: WorkflowKind) {
  switch (workflowKind) {
    case "gitlab":
      return "GitLab Deployment";
    case "docker_app":
      return "App Deployment";
    case "ssh_audit":
      return "SSH Audit Timeline";
    case "filesystem":
      return "Filesystem Timeline";
    case "deployment":
      return "Deployment Timeline";
    default:
      return "Operation Timeline";
  }
}

function hasGitLabReady(text: string) {
  return /GITLAB_HTTP_READY=OK|GITLAB_HEALTH_WAIT=OK|health:\s*healthy|health=healthy/i.test(text);
}

function hasDockerAppReady(text: string) {
  return /DOCKER_APP_HTTP_READY=OK|health:\s*healthy|health=healthy/i.test(text);
}

function extractTargetPath(payload: ToolPayload) {
  const direct = stringValue(payload.input?.path);
  if (direct) return direct;
  const command = payload.command ?? "";
  const fromTarget = stringValue(payload.input?.target);
  if (fromTarget.includes(":")) return fromTarget.slice(fromTarget.indexOf(":") + 1);
  if (fromTarget.startsWith("/")) return fromTarget;
  const quoted = command.match(/(?:\/srv|\/opt|\/home\/[^\s'"]+\/[^\s'"]+)[^\s'"]*/)?.[0];
  return quoted ?? "";
}

function extractHost(command: string) {
  const tokens = command.match(/'[^']+'|"[^"]+"|\S+/g) ?? [];
  const sshIndex = tokens.findIndex((token) => token === "ssh");
  if (sshIndex === -1) return "";
  for (let index = sshIndex + 1; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";
    if (token.startsWith("-")) {
      index += 1;
      continue;
    }
    return token.replace(/^['"]|['"]$/g, "");
  }
  return "";
}

function stringValue(value: unknown) {
  return typeof value === "string" ? value : "";
}
