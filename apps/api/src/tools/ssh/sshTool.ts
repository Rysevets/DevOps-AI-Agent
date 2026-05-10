import type { ToolCallRequest, ToolCallResult } from "@devops-agent/shared";
import { CommandTool } from "../commandTool.js";
import { rememberSshServer } from "../../memory/serverMemory.js";
import { getSudoPasswordSecret } from "../../memory/serverSecrets.js";

const SERVER_AUDIT_COMMANDS = [
  "uname -a",
  "cat /etc/os-release",
  "uptime",
  "df -h",
  "free -m",
  "id",
  "who",
  "ss -tulpn",
  "systemctl --failed --no-pager",
  "journalctl -p err --since '24 hours ago' --no-pager | tail -200",
  "docker ps 2>/dev/null || true",
  "docker images 2>/dev/null || true",
  "crontab -l 2>/dev/null || true"
];

export class SshTool extends CommandTool {
  name = "ssh";
  description = "SSH wrapper with host allowlist, remote command classification, read-only server audit, and approval-gated writes.";

  async execute(request: ToolCallRequest): Promise<ToolCallResult> {
    const host = String(request.input.host ?? "");
    const command = this.commandFor(request);
    if (!host || !command) return { ok: false, status: "blocked", risk: "READ_ONLY", error: "host and command are required" };
    const hostBlock = this.localRunner.guardSshHost(host);
    if (hostBlock) return hostBlock;
    const sudoPassword = commandNeedsSudo(command) ? await getSudoPasswordSecret({ userId: request.userId, sshTarget: host }) : null;
    const remoteCommand = sudoPassword ? withSudoPasswordFunction(command) : command;
    const sshCommand = `ssh -o BatchMode=yes -o ConnectTimeout=10 ${quote(host)} ${quote(remoteCommand)}`;
    const result = await this.runCommand(
      {
        ...request,
        input: {
          ...request.input,
          __approvalPreview: {
            ...(isRecord(request.input.__approvalPreview) ? request.input.__approvalPreview : {}),
            reason: isRecord(request.input.__approvalPreview) && typeof request.input.__approvalPreview.reason === "string" ? request.input.__approvalPreview.reason : this.approvalReason(request, host),
            target: isRecord(request.input.__approvalPreview) && typeof request.input.__approvalPreview.target === "string" ? request.input.__approvalPreview.target : host
          }
        }
      },
      sshCommand,
      { allowOutsideWorkspacePaths: true, timeoutMs: Number(request.input.timeoutMs ?? 120_000), stdin: sudoPassword ? `${sudoPassword}\n` : undefined }
    );
    await rememberSshServer({
      userId: request.userId,
      sessionId: request.sessionId,
      target: host,
      sshCommand,
      commandRunId: result.commandRunId
    });
    return result;
  }

  private commandFor(request: ToolCallRequest) {
    if (request.action === "server_baseline_audit") return SERVER_AUDIT_COMMANDS.join(" && printf '\\n---\\n' && ");
    if (request.action === "ssh_audit") {
      return "sshd -T 2>/dev/null | grep -Ei 'permitrootlogin|passwordauthentication|pubkeyauthentication|x11forwarding' || grep -Ei 'PermitRootLogin|PasswordAuthentication|PubkeyAuthentication|X11Forwarding' /etc/ssh/sshd_config";
    }
    if (request.action === "run_remote_command") return String(request.input.command ?? "");
    if (request.action === "connect") return "printf 'ssh connection ok: '; hostname";
    return String(request.input.command ?? "");
  }

  private approvalReason(request: ToolCallRequest, host: string) {
    if (request.action === "server_baseline_audit") {
      return [
        `Нужно подтверждение на удалённое подключение по SSH к ${host}.`,
        "Выполню только диагностические read-only команды для предварительного аудита сервера: версия ОС и ядра, uptime, диски, память, пользователь, сессии, открытые порты, failed systemd units, ошибки journal, Docker-объекты и crontab.",
        "Конфигурацию, сервисы, пакеты и файлы менять не буду. Сама SSH-сессия может оставить записи в системных журналах доступа."
      ].join(" ");
    }
    return [
      `Нужно подтверждение на удалённое подключение по SSH к ${host}.`,
      "Если удалённая команда read-only, конфигурация сервера не будет изменена; сама SSH-сессия может оставить записи в журналах доступа."
    ].join(" ");
  }
}

function quote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function commandNeedsSudo(command: string) {
  return /(^|[;&|]\s*)sudo(\s|$)/.test(command);
}

function withSudoPasswordFunction(command: string) {
  return [
    "read -r __DEVOPS_SUDO_PASSWORD",
    "sudo() { printf '%s\\n' \"$__DEVOPS_SUDO_PASSWORD\" | command sudo -S -p '' \"$@\"; }",
    `sudo -v && ${command}`
  ].join("\n");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
