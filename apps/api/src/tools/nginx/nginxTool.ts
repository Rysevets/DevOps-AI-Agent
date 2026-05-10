import type { ToolCallRequest, ToolCallResult } from "@devops-agent/shared";
import { CommandTool } from "../commandTool.js";

export class NginxTool extends CommandTool {
  name = "nginx";
  description = "Nginx config/status checks are read-only; reload/restart require approval.";

  async execute(request: ToolCallRequest): Promise<ToolCallResult> {
    const site = safeSite(String(request.input.site ?? ""));
    const map: Record<string, string> = {
      status: "systemctl status --no-pager nginx || service nginx status",
      validate_config: "sudo nginx -t",
      list_sites: "find /etc/nginx/sites-enabled /etc/nginx/conf.d -maxdepth 1 -type f -printf '%p\\n' 2>/dev/null | sort",
      show_site: site ? `sed -n '1,220p' ${quote(site)}` : "find /etc/nginx/sites-enabled /etc/nginx/conf.d -maxdepth 1 -type f -printf '%p\\n' 2>/dev/null | sort",
      reload: "sudo systemctl reload nginx",
      restart: "sudo systemctl restart nginx"
    };
    const command = map[request.action];
    if (!command) return { ok: false, status: "blocked", risk: "READ_ONLY", error: `Unsupported nginx action: ${request.action}` };
    return this.runCommand(request, command, { allowOutsideWorkspacePaths: true });
  }
}

function safeSite(value: string) {
  const clean = value.trim();
  if (!clean) return "";
  if (!/^\/etc\/nginx\/[a-zA-Z0-9._/-]+$/.test(clean)) return "";
  return clean;
}

function quote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
