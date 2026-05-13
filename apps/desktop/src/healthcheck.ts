import { spawn } from "node:child_process";
import net from "node:net";
import type { DesktopConfig } from "./configManager.js";
import { platformSummary } from "./platformTools.js";

export type HealthStatus = "ok" | "warn" | "error";

export type HealthItem = {
  name: string;
  status: HealthStatus;
  message: string;
};

export type HealthReport = {
  generatedAt: string;
  items: HealthItem[];
};

export async function runHealthcheck(config: DesktopConfig) {
  const platform = platformSummary();
  const [api, web, postgres, redis, ollama, docker, dockerCompose, git, ssh] = await Promise.all([
    httpCheck("API", `http://127.0.0.1:${config.apiPort}/api/health`, config.localAuthToken),
    httpCheck("Web", `http://127.0.0.1:${config.webPort}`),
    tcpCheck("Postgres", config.databaseUrl),
    tcpCheck("Redis", config.redisUrl),
    httpCheck("Ollama", `${config.ollamaUrl.replace(/\/$/, "")}/api/tags`, undefined, true),
    commandCheck("Docker", "docker", ["--version"], true),
    commandCheck("Docker Compose", "docker", ["compose", "version"], true),
    commandCheck("Git", "git", ["--version"]),
    commandCheck("SSH", "ssh", ["-V"])
  ]);
  return {
    generatedAt: new Date().toISOString(),
    items: [
      { name: "Platform", status: "ok", message: `${platform.platform}/${platform.arch} ${platform.release}; shell=${platform.shell}` },
      api,
      web,
      postgres,
      redis,
      ollama,
      docker,
      dockerCompose,
      git,
      ssh
    ]
  } satisfies HealthReport;
}

export async function httpCheck(name: string, url: string, token?: string, optional = false): Promise<HealthItem> {
  try {
    const response = await fetch(url, {
      headers: token ? { "x-local-auth-token": token } : undefined,
      signal: AbortSignal.timeout(2500)
    });
    return response.ok
      ? { name, status: "ok", message: `${response.status} ${response.statusText}` }
      : { name, status: optional ? "warn" : "error", message: `${response.status} ${response.statusText}` };
  } catch (error) {
    return { name, status: optional ? "warn" : "error", message: error instanceof Error ? error.message : String(error) };
  }
}

async function tcpCheck(name: string, url: string): Promise<HealthItem> {
  const parsed = new URL(url);
  const port = Number(parsed.port || (parsed.protocol === "redis:" ? 6379 : 5432));
  const host = parsed.hostname || "127.0.0.1";
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port, timeout: 2000 });
    socket.once("connect", () => {
      socket.destroy();
      resolve({ name, status: "ok", message: `${host}:${port} reachable` });
    });
    socket.once("timeout", () => {
      socket.destroy();
      resolve({ name, status: "error", message: `${host}:${port} timeout` });
    });
    socket.once("error", (error) => resolve({ name, status: "error", message: error.message }));
  });
}

function commandCheck(name: string, command: string, args: string[], optional = false): Promise<HealthItem> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      output += chunk.toString();
    });
    child.once("error", (error) => resolve({ name, status: optional ? "warn" : "error", message: error.message }));
    child.once("close", (code) => {
      resolve({
        name,
        status: code === 0 ? "ok" : optional ? "warn" : "error",
        message: output.trim() || `exit ${code ?? "unknown"}`
      });
    });
  });
}
