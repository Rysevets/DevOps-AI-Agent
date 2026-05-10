import type { ToolCallRequest, ToolCallResult } from "@devops-agent/shared";
import { CommandTool } from "../commandTool.js";

export class PackageManagerTool extends CommandTool {
  name = "package_manager";
  description = "Package manager inspection and installs; installs always require approval.";

  async execute(request: ToolCallRequest): Promise<ToolCallResult> {
    const pkg = String(request.input.package ?? "");
    const manager = String(request.input.manager ?? "apt-get");
    if (request.action === "list") return this.runCommand(request, "dpkg -l 2>/dev/null | head -200 || rpm -qa | head -200 || apk info | head -200");
    if (request.action === "install") return this.runCommand(request, `${manager} install ${quote(pkg)}`);
    return { ok: false, status: "blocked", risk: "READ_ONLY", error: `Unsupported package manager action: ${request.action}` };
  }
}

function quote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
