import type { ToolCallRequest, ToolCallResult } from "@devops-agent/shared";
import { CommandTool } from "./commandTool.js";

export class ShellTool extends CommandTool {
  name = "shell";
  description = "Runs local shell commands. Read-only runs execute immediately; state-changing runs require approval.";

  async execute(request: ToolCallRequest): Promise<ToolCallResult> {
    const command = String(request.input.command ?? "");
    return this.runCommand(request, command, { cwd: String(request.input.cwd ?? process.cwd()) });
  }
}
