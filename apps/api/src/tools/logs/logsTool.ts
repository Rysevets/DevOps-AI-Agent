import type { ToolCallRequest, ToolCallResult } from "@devops-agent/shared";
import { CommandTool } from "../commandTool.js";

export class LogsTool extends CommandTool {
  name = "logs";
  description = "Reads logs in chunks, summarizes errors, and detects repeated patterns.";

  async execute(request: ToolCallRequest): Promise<ToolCallResult> {
    if (request.action === "journal_errors") {
      return this.runCommand(request, `journalctl -p err --since ${quote(String(request.input.since ?? "24 hours ago"))} --no-pager | tail -500`, { allowOutsideWorkspacePaths: true });
    }
    if (request.action === "analyze_log_file") {
      return this.runCommand(request, `tail -n ${Number(request.input.lines ?? 2000)} ${quote(String(request.input.path ?? "/var/log/syslog"))} | grep -Eai 'error|failed|exception|panic|fatal|timeout' | tail -300`, { allowOutsideWorkspacePaths: true });
    }
    if (request.action === "docker_logs_errors") {
      return this.runCommand(request, `docker logs --tail ${Number(request.input.tail ?? 1000)} ${quote(String(request.input.container ?? ""))} 2>&1 | grep -Eai 'error|failed|exception|panic|fatal|timeout' | tail -300`);
    }
    return { ok: false, status: "blocked", risk: "READ_ONLY", error: `Unsupported logs action: ${request.action}` };
  }
}

function quote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
