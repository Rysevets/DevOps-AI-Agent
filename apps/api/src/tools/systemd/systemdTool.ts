import type { ToolCallRequest, ToolCallResult } from "@devops-agent/shared";
import { CommandTool } from "../commandTool.js";

export class SystemdTool extends CommandTool {
  name = "systemd";
  description = "systemd service inspection is read-only; restart/reload/enable/disable require approval.";

  async execute(request: ToolCallRequest): Promise<ToolCallResult> {
    const unit = serviceName(String(request.input.unit ?? request.input.service ?? ""));
    const map: Record<string, string> = {
      status: unit ? `systemctl status --no-pager ${quote(unit)}` : "systemctl --failed --no-pager",
      list_failed: "systemctl --failed --no-pager",
      list_running: "systemctl list-units --type=service --state=running --no-pager",
      restart: `sudo systemctl restart ${quote(required(unit, "unit"))}`,
      reload: `sudo systemctl reload ${quote(required(unit, "unit"))}`,
      enable: `sudo systemctl enable ${quote(required(unit, "unit"))}`,
      disable: `sudo systemctl disable ${quote(required(unit, "unit"))}`
    };
    const command = map[request.action];
    if (!command) return { ok: false, status: "blocked", risk: "READ_ONLY", error: `Unsupported systemd action: ${request.action}` };
    if (command.includes("__missing__")) return { ok: false, status: "blocked", risk: "READ_ONLY", error: "systemd unit is required for this action" };
    return this.runCommand(request, command);
  }
}

function serviceName(value: string) {
  const clean = value.trim();
  if (!clean) return "";
  return /^[a-zA-Z0-9@_.:-]+$/.test(clean) ? clean : "";
}

function required(value: string, name: string) {
  return value || `__missing_${name}__`;
}

function quote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
