import { describe, expect, it } from "vitest";
import { CicdTool } from "../src/tools/cicd/cicdTool.js";
import { DockerTool } from "../src/tools/docker/dockerTool.js";
import { NginxTool } from "../src/tools/nginx/nginxTool.js";
import { SystemdTool } from "../src/tools/systemd/systemdTool.js";
import { classifyCommand } from "../src/permissions/commandClassifier.js";
import { AgentCore } from "../src/agent/agentCore.js";
import type { ToolCallRequest } from "@devops-agent/shared";
import { LocalRunner } from "../src/runtime/localRunner.js";
import { buildLocalRunnerPolicy } from "../src/runtime/localRunnerPolicy.js";
import { PermissionEngine } from "../src/permissions/permissionEngine.js";

type IntentProbe = {
  detectToolIntent(message: string, history?: { role: string; content: string }[]): Omit<ToolCallRequest, "sessionId" | "userId"> | null;
};

const request = {
  sessionId: "00000000-0000-0000-0000-000000000001",
  userId: "00000000-0000-0000-0000-000000000001"
};

describe("production deployment safety", () => {
  it("classifies docker compose down as deployment/runtime state change", () => {
    expect(classifyCommand("docker compose down --remove-orphans").risk).toBe("DEPLOY");
    expect(classifyCommand("ssh test@100.75.157.31 'docker compose down --remove-orphans'").risk).toBe("DEPLOY");
  });

  it("Docker tool uses explicit compose file, project directory, and project name", async () => {
    const tool = new DockerTool();
    const result = await tool.execute({
      ...request,
      tool: "docker",
      action: "docker_compose_up",
      input: {
        cwd: "/home/andrej/DevOps-AI-Agent",
        composeFile: "/home/andrej/DevOps-AI-Agent/docker-compose.yml",
        projectDirectory: "/home/andrej/DevOps-AI-Agent",
        projectName: "myapp"
      }
    });
    expect(result.status).toBe("approval_required");
    expect(result.preview?.command).toContain("docker compose -f '/home/andrej/DevOps-AI-Agent/docker-compose.yml'");
    expect(result.preview?.command).toContain("--project-directory '/home/andrej/DevOps-AI-Agent'");
    expect(result.preview?.command).toContain("-p 'myapp' up -d");
    expect(result.preview?.command).not.toMatch(/(^|\s)docker compose up -d(\s|$)/);
  });

  it("CI/CD templates avoid bare docker compose deploys", async () => {
    const tool = new CicdTool();
    const jenkins = await tool.execute({ ...request, tool: "cicd_generator", action: "generate_jenkinsfile", input: { stack: "node" } });
    const gitlab = await tool.execute({ ...request, tool: "cicd_generator", action: "generate_gitlab_ci", input: { stack: "node" } });
    for (const output of [jenkins.output ?? "", gitlab.output ?? ""]) {
      expect(output).toContain("docker compose -f");
      expect(output).toContain("--project-directory");
      expect(output).toContain("curl -fsS");
      expect(output).not.toMatch(/(^|\s)docker compose up -d(\s|$)/);
    }
  });

  it("natural-language generic compose deploy does not produce a bare deploy command", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("запусти docker compose up для проекта");
    expect(intent?.tool).toBe("shell");
    expect(String(intent?.input.command)).toContain("requires an explicit compose file");
    expect(String(intent?.input.command)).not.toContain("docker compose up -d");
  });

  it("routes nginx and systemd operations through typed tools", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    expect(core.detectToolIntent("проверь конфиг nginx")).toMatchObject({ tool: "nginx", action: "validate_config" });
    expect(core.detectToolIntent("перезапусти сервис nginx.service")).toMatchObject({ tool: "systemd", action: "restart", input: { unit: "nginx.service" } });
  });

  it("nginx reload and systemd restart require approval, while status checks are read-only", async () => {
    const policy = buildLocalRunnerPolicy();
    policy.capabilities.nginx = { enabled: true };
    policy.capabilities.systemd = { enabled: true };
    const runner = new LocalRunner(policy);
    const nginx = new NginxTool(new PermissionEngine(), runner);
    const systemd = new SystemdTool(new PermissionEngine(), runner);
    const nginxStatus = await nginx.execute({ ...request, tool: "nginx", action: "status", input: {} });
    const nginxReload = await nginx.execute({ ...request, tool: "nginx", action: "reload", input: {} });
    const systemdRestart = await systemd.execute({ ...request, tool: "systemd", action: "restart", input: { unit: "nginx.service" } });
    expect(nginxStatus.risk).toBe("READ_ONLY");
    expect(nginxReload.status).toBe("approval_required");
    expect(nginxReload.risk).toBe("WRITE");
    expect(systemdRestart.status).toBe("approval_required");
    expect(systemdRestart.risk).toBe("WRITE");
  });

  it("generic Docker app deploy requires a repo URL before doing anything operational", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("задеплой приложение в docker на сервере ssh test@100.75.157.31");
    expect(intent?.tool).toBe("shell");
    expect(String(intent?.input.command)).toContain("нужен URL репозитория");
    expect(String(intent?.input.command)).not.toContain("docker compose");
  });

  it("generic Docker app deploy starts with read-only preflight", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("задеплой приложение https://github.com/example/myapp.git в docker на сервере ssh test@100.75.157.31 порт 3000");
    expect(intent?.tool).toBe("ssh");
    expect(intent?.action).toBe("run_remote_command");
    expect(intent?.input.summaryKind).toBe("docker_app_preflight");
    expect(String(intent?.input.command)).toContain("git ls-remote");
    expect(String(intent?.input.command)).toContain("DOCKER_APP_PREFLIGHT_STATUS");
    expect(String(intent?.input.command)).not.toContain("docker compose up -d");
  });

  it("generic Docker app deploy uses explicit compose and health verification after successful preflight", () => {
    const core = new AgentCore() as unknown as IntentProbe;
    const intent = core.detectToolIntent("продолжай деплой приложения https://github.com/example/myapp.git в docker на сервере ssh test@100.75.157.31 порт 3000", [
      { role: "user", content: "сервер ssh test@100.75.157.31 repo https://github.com/example/myapp.git" },
      { role: "assistant", content: "Read-only preflight выполнен.\nDOCKER_APP_PREFLIGHT_MYAPP_STATUS=OK\nDOCKER_APP_PREFLIGHT_STATUS=OK" }
    ]);
    expect(intent?.tool).toBe("ssh");
    expect(intent?.action).toBe("run_remote_command");
    expect(intent?.input.summaryKind).toBe("docker_app_deploy");
    expect(String(intent?.input.command)).toContain("docker compose -f");
    expect(String(intent?.input.command)).toContain("--project-directory");
    expect(String(intent?.input.command)).toContain("DOCKER_APP_HTTP_READY");
    expect(String(intent?.input.command)).not.toMatch(/(^|\s)docker compose up -d(\s|$)/);
  });
});
