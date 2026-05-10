import type { ApprovalRequest } from "./api";

export interface ApprovalPresentation {
  title: string;
  reason: string;
  riskLabel: string;
  riskTone: "default" | "warning" | "danger";
  tool: string;
  action: string;
  target?: string;
  command: string;
  masked: boolean;
  strongConfirmationPhrase?: string;
  diff?: string;
}

export function presentApproval(approval: ApprovalRequest): ApprovalPresentation {
  const preview = approval.payload?.preview;
  const tool = approval.payload?.tool ?? "shell";
  const action = approval.payload?.action ?? approval.action_type ?? "command";
  const command = preview?.command ?? approval.command ?? approval.payload?.command ?? fallbackCommand(approval);
  const target = preview?.target ?? extractTargetFromCommand(command);
  return {
    title: humanTitle(tool, action, approval.risk_level),
    reason: preview?.reason ?? approval.reason,
    riskLabel: riskLabel(approval),
    riskTone: riskTone(approval.risk_level),
    tool,
    action,
    target,
    command,
    masked: Boolean(preview?.masked),
    strongConfirmationPhrase: preview?.strongConfirmationPhrase,
    diff: preview?.diff
  };
}

function humanTitle(tool: string, action: string, risk: string) {
  if (tool === "ssh" && action === "server_baseline_audit") return "SSH-аудит";
  if (tool === "ssh" && action === "run_remote_command" && risk === "READ_ONLY") return "Read-only проверка по SSH";
  if (tool === "ssh") return "SSH-действие";
  if (tool === "filesystem" && /create_directory/.test(action)) return "Создать директорию";
  if (tool === "filesystem" && /write_text_file/.test(action)) return "Записать файл";
  if (tool === "filesystem" && /delete_file/.test(action)) return "Удалить файл";
  if (tool === "docker" && /compose_up/.test(action)) return "Docker Compose деплой";
  if (tool === "docker") return "Docker-действие";
  if (tool === "shell") return risk === "READ_ONLY" ? "Read-only shell-проверка" : "Shell-команда";
  return `${humanize(tool)} ${humanize(action)}`.trim();
}

function fallbackCommand(approval: ApprovalRequest) {
  const input = approval.payload?.input;
  if (!input) return "";
  if (typeof input.command === "string") return input.command;
  if (typeof input.path === "string") return input.path;
  if (typeof input.host === "string") return input.host;
  return "";
}

function riskLabel(approval: ApprovalRequest) {
  if (approval.payload?.tool === "ssh" && approval.risk_level === "READ_ONLY") return "SSH read-only";
  return approval.risk_level;
}

function riskTone(risk: string): ApprovalPresentation["riskTone"] {
  if (["DESTRUCTIVE", "DANGEROUS", "DELETE"].includes(risk)) return "danger";
  if (["WRITE", "CREATE", "EDIT", "INSTALL", "DEPLOY", "READ_ONLY"].includes(risk)) return "warning";
  return "default";
}

function humanize(value: string) {
  return value
    .replaceAll(/[_-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\w/, (char) => char.toUpperCase());
}

function extractTargetFromCommand(command: string) {
  const sshTarget = command.match(/\bssh(?:\s+-\S+(?:\s+\S+)*)*\s+'?([^'\s]+)'?\s+/i)?.[1];
  if (sshTarget) return sshTarget;
  const path = command.match(/(\/(?:srv|opt|home|var|tmp|etc)\/[^\s'"`]+)/)?.[1];
  if (path) return path;
  return undefined;
}
