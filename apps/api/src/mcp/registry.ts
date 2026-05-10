import type { McpToolServer } from "./types.js";
import { ToolRegistry } from "../tools/registry.js";

export class McpRegistry {
  private readonly servers = new Map<string, McpToolServer>();

  constructor(private readonly tools = new ToolRegistry()) {
    this.bootstrapBuiltIns();
  }

  register(server: McpToolServer) {
    this.servers.set(server.id, server);
  }

  list() {
    return [...this.servers.values()].map(({ id, name, capabilities }) => ({ id, name, capabilities }));
  }

  get(id: string) {
    return this.servers.get(id);
  }

  private bootstrapBuiltIns() {
    const map: Array<[string, string, string, string[]]> = [
      ["mcp-shell", "Shell MCP", "shell", ["run_readonly_command", "request_write_command", "request_destructive_command"]],
      ["mcp-filesystem", "Filesystem MCP", "filesystem", ["read_file", "list_dir", "write_file_with_confirmation", "edit_file_with_diff", "delete_file_with_confirmation"]],
      ["mcp-ssh", "SSH MCP", "ssh", ["connect", "run_remote_command", "upload_file", "download_file", "manage_known_hosts"]],
      ["mcp-git", "Git MCP", "git", ["clone_repo", "pull", "checkout", "status", "diff", "commit", "push"]],
      ["mcp-docker", "Docker MCP", "docker", ["docker_ps", "docker_logs", "docker_compose_up", "docker_compose_down", "build_image", "inspect_container"]],
      ["mcp-cicd", "CI/CD MCP", "cicd_generator", ["generate_jenkinsfile", "validate_jenkinsfile", "generate_github_actions", "generate_gitlab_ci", "deploy_pipeline"]],
      ["mcp-logs", "Logs MCP", "logs", ["analyze_log_file", "summarize_errors", "detect_anomalies", "correlate_events", "suggest_remediation"]],
      ["mcp-security", "Security MCP", "security_audit", ["server_baseline_audit", "ssh_audit", "firewall_audit", "package_vulnerability_check", "docker_security_audit", "permission_audit"]],
      ["mcp-memory", "Memory MCP", "memory", ["save_session", "load_session", "summarize_session", "save_project_profile", "retrieve_relevant_context"]],
      ["mcp-computer-use", "Computer Use MCP", "computer_use", ["get_state", "screenshot", "open_url", "click", "type", "key", "close"]],
      ["mcp-desktop-use", "Desktop Use MCP", "desktop_use", ["get_state", "screenshot", "click", "type", "key"]]
    ];
    for (const [id, name, toolName, capabilities] of map) {
      this.register({
        id,
        name,
        capabilities,
        call: async (request) => {
          const tool = this.tools.get(toolName);
          if (!tool) return { ok: false, status: "blocked", risk: "READ_ONLY", error: `No tool bound for ${toolName}` };
          return tool.execute(request);
        }
      });
    }
  }
}
