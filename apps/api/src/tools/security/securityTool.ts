import type { ToolCallRequest, ToolCallResult } from "@devops-agent/shared";
import { CommandTool } from "../commandTool.js";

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

export class SecurityTool extends CommandTool {
  name = "security_audit";
  description = "Defensive-only server, SSH, firewall, package, Docker, permission, and repository audit checks.";

  async execute(request: ToolCallRequest): Promise<ToolCallResult> {
    if (request.action === "server_baseline_audit") {
      return this.runCommand(request, SERVER_AUDIT_COMMANDS.join(" && printf '\\n---\\n' && "), { allowOutsideWorkspacePaths: true });
    }
    if (request.action === "ssh_audit") {
      return this.runCommand(request, "sshd -T 2>/dev/null | grep -Ei 'permitrootlogin|passwordauthentication|pubkeyauthentication|x11forwarding' || grep -Ei 'PermitRootLogin|PasswordAuthentication|PubkeyAuthentication|X11Forwarding' /etc/ssh/sshd_config", { allowOutsideWorkspacePaths: true });
    }
    if (request.action === "firewall_audit") {
      return this.runCommand(request, "ufw status verbose 2>/dev/null || firewall-cmd --list-all 2>/dev/null || iptables -S | head -200", { allowOutsideWorkspacePaths: true });
    }
    if (request.action === "docker_security_audit") {
      return this.runCommand(request, "docker ps --format '{{.ID}} {{.Names}}' | while read id name; do echo === $name; docker inspect --format 'User={{.Config.User}} Privileged={{.HostConfig.Privileged}} Network={{.HostConfig.NetworkMode}}' $id; done");
    }
    if (request.action === "disk_usage_audit") {
      return this.runCommand(
        request,
        [
          "df -h",
          "printf '\\n--- root top-level ---\\n'",
          "du -xhd1 / 2>/dev/null | sort -h",
          "printf '\\n--- var top-level ---\\n'",
          "du -xhd1 /var 2>/dev/null | sort -h",
          "printf '\\n--- var/lib top-level ---\\n'",
          "du -xhd1 /var/lib 2>/dev/null | sort -h",
          "printf '\\n--- home top-level ---\\n'",
          "du -xhd1 /home 2>/dev/null | sort -h",
          "printf '\\n--- timeshift top-level ---\\n'",
          "du -xhd1 /timeshift 2>/dev/null | sort -h"
        ].join(" && "),
        { allowOutsideWorkspacePaths: true, timeoutMs: 120_000 }
      );
    }
    return { ok: false, status: "blocked", risk: "READ_ONLY", error: `Unsupported security action: ${request.action}` };
  }
}
