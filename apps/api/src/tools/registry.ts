import type { AgentTool } from "./types.js";
import { ShellTool } from "./shellTool.js";
import { FilesystemTool } from "./filesystem/filesystemTool.js";
import { GitTool } from "./git/gitTool.js";
import { DockerTool } from "./docker/dockerTool.js";
import { LogsTool } from "./logs/logsTool.js";
import { SecurityTool } from "./security/securityTool.js";
import { CicdTool } from "./cicd/cicdTool.js";
import { SshTool } from "./ssh/sshTool.js";
import { KubernetesTool } from "./kubernetes/kubernetesTool.js";
import { JenkinsTool } from "./jenkins/jenkinsTool.js";
import { PackageManagerTool } from "./package-manager/packageManagerTool.js";
import { ComputerUseTool } from "./computer-use/computerUseTool.js";
import { DesktopUseTool } from "./desktop-use/desktopUseTool.js";
import { SystemdTool } from "./systemd/systemdTool.js";
import { NginxTool } from "./nginx/nginxTool.js";

class PlaceholderTool implements AgentTool {
  constructor(public readonly name: string, public readonly description: string) {}
  async execute() {
    return {
      ok: false,
      status: "blocked" as const,
      risk: "READ_ONLY" as const,
      error: `${this.name} tool interface is registered; production adapter TODO.`
    };
  }
}

export class ToolRegistry {
  private readonly tools = new Map<string, AgentTool>();

  constructor() {
    this.register(new ShellTool());
    this.register(new SshTool());
    this.register(new FilesystemTool());
    this.register(new GitTool());
    this.register(new DockerTool());
    this.register(new LogsTool());
    this.register(new SecurityTool());
    this.register(new CicdTool());
    this.register(new KubernetesTool());
    this.register(new JenkinsTool());
    this.register(new PackageManagerTool());
    this.register(new SystemdTool());
    this.register(new NginxTool());
    this.register(new ComputerUseTool());
    this.register(new DesktopUseTool());
    this.register(new PlaceholderTool("cloud", "Cloud/API adapters are registered behind provider allowlists; production adapter TODO."));
  }

  register(tool: AgentTool) {
    this.tools.set(tool.name, tool);
  }

  get(name: string) {
    return this.tools.get(name);
  }

  list() {
    return [...this.tools.values()].map(({ name, description }) => ({ name, description }));
  }
}
