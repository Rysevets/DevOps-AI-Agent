import type { ToolCallRequest, ToolCallResult } from "@devops-agent/shared";
import { CommandTool } from "../commandTool.js";

export class DockerTool extends CommandTool {
  name = "docker";
  description = "Docker inspect/logs/ps are read-only; build/compose up/down/prune require approval.";

  async execute(request: ToolCallRequest): Promise<ToolCallResult> {
    const cwd = String(request.input.cwd ?? process.cwd());
    const target = String(request.input.target ?? "");
    const composeFile = String(request.input.composeFile ?? "docker-compose.yml");
    const projectDirectory = String(request.input.projectDirectory ?? cwd);
    const projectName = String(request.input.projectName ?? "devops-agent-app");
    const map: Record<string, string> = {
      docker_ps: "docker ps --format 'table {{.ID}}\t{{.Image}}\t{{.Status}}\t{{.Names}}'",
      docker_images: "docker images",
      docker_logs: `docker logs --tail ${Number(request.input.tail ?? 200)} ${quote(target)}`,
      inspect_container: `docker inspect ${quote(target)}`,
      build_image: `docker build -t ${quote(String(request.input.tag ?? "devops-agent-image"))} .`,
      docker_compose_up: `test -f ${quote(composeFile)} && docker compose -f ${quote(composeFile)} --project-directory ${quote(projectDirectory)} -p ${quote(projectName)} up -d`,
      docker_compose_down: `test -f ${quote(composeFile)} && docker compose -f ${quote(composeFile)} --project-directory ${quote(projectDirectory)} -p ${quote(projectName)} down --remove-orphans`,
      docker_system_prune: "docker system prune --force"
    };
    const command = map[request.action];
    if (!command) return { ok: false, status: "blocked", risk: "READ_ONLY", error: `Unsupported docker action: ${request.action}` };
    return this.runCommand(request, command, { cwd });
  }
}

function quote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
