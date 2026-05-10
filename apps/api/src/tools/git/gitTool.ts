import type { ToolCallRequest, ToolCallResult } from "@devops-agent/shared";
import { CommandTool } from "../commandTool.js";

export class GitTool extends CommandTool {
  name = "git";
  description = "Git status/diff/read operations execute directly; clone/commit/push require approval.";

  async execute(request: ToolCallRequest): Promise<ToolCallResult> {
    const cwd = String(request.input.cwd ?? process.cwd());
    const map: Record<string, string> = {
      status: "git status --short --branch",
      diff: "git diff --stat && git diff -- . ':!package-lock.json'",
      pull: "git pull --ff-only",
      push: "git push",
      commit: `git commit -am ${quote(String(request.input.message ?? "agent update"))}`,
      clone_repo: `git clone ${quote(String(request.input.repoUrl ?? ""))} ${quote(String(request.input.targetDir ?? ""))}`,
      checkout: `git checkout ${quote(String(request.input.ref ?? ""))}`
    };
    const command = map[request.action];
    if (!command) return { ok: false, status: "blocked", risk: "READ_ONLY", error: `Unsupported git action: ${request.action}` };
    return this.runCommand(request, command, { cwd });
  }
}

function quote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
