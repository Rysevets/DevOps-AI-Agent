import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import type { DesktopConfig } from "./configManager.js";
import { saveDesktopConfig } from "./configManager.js";
import { findFreePort } from "./ports.js";
import type { RuntimePaths } from "./runtimePaths.js";
import { DESKTOP_HOST, assertDesktopHost } from "./security.js";
import { createLogger, ensureDir, pipeLog, type RuntimeLogger } from "./logger.js";
import { httpCheck, runHealthcheck, type HealthReport } from "./healthcheck.js";

type ManagedProcessName = "api" | "worker" | "web";

type ManagedProcess = {
  name: ManagedProcessName;
  process: ChildProcess;
  logger: RuntimeLogger;
};

export type RuntimeStartResult = {
  ok: boolean;
  url?: string;
  health: HealthReport;
  error?: string;
};

export class ProcessManager {
  private processes = new Map<ManagedProcessName, ManagedProcess>();
  private desktopLogger: RuntimeLogger;

  constructor(private readonly paths: RuntimePaths, private config: DesktopConfig) {
    ensureDir(paths.logsDir);
    ensureDir(paths.tempDir);
    this.desktopLogger = createLogger(paths.logsDir, "desktop");
  }

  async start(): Promise<RuntimeStartResult> {
    try {
      assertDesktopHost(this.config.host);
      this.config.apiPort = await findFreePort(DESKTOP_HOST);
      this.config.webPort = await findFreePort(DESKTOP_HOST, this.config.apiPort + 1);
      saveDesktopConfig(this.paths, this.config);
      this.desktopLogger.write(`Starting desktop runtime api=${this.config.apiPort} web=${this.config.webPort}`);

      this.startApi();
      await this.waitForHttp("API", `http://${DESKTOP_HOST}:${this.config.apiPort}/api/health`, this.config.localAuthToken);
      this.startWorker();
      this.startWeb();
      await this.waitForHttp("Web", `http://${DESKTOP_HOST}:${this.config.webPort}`);

      const health = await runHealthcheck(this.config);
      return { ok: true, url: `http://${DESKTOP_HOST}:${this.config.webPort}`, health };
    } catch (error) {
      this.desktopLogger.write(`Runtime failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
      const health = await runHealthcheck(this.config);
      await this.stopStartedProcesses();
      return { ok: false, health, error: error instanceof Error ? error.message : String(error) };
    }
  }

  async stop() {
    this.desktopLogger.write("Stopping desktop runtime");
    await Promise.all(Array.from(this.processes.keys()).map((name) => this.stopProcess(name)));
    this.desktopLogger.close();
  }

  async restart() {
    await this.stop();
    return this.start();
  }

  private startApi() {
    this.requireEntry("API", this.paths.apiEntry);
    this.spawnNode("api", this.paths.apiEntry, {
      ...this.commonEnv(),
      HOST: DESKTOP_HOST,
      API_HOST: DESKTOP_HOST,
      PORT: String(this.config.apiPort),
      API_PORT: String(this.config.apiPort)
    });
  }

  private startWorker() {
    this.requireEntry("Worker", this.paths.workerEntry);
    this.spawnNode("worker", this.paths.workerEntry, this.commonEnv());
  }

  private startWeb() {
    this.requireEntry("Web", this.paths.webEntry);
    this.spawnNode("web", this.paths.webEntry, {
      ...this.commonEnv(),
      HOSTNAME: DESKTOP_HOST,
      PORT: String(this.config.webPort),
      NEXT_PUBLIC_API_URL: `http://${DESKTOP_HOST}:${this.config.apiPort}`,
      API_INTERNAL_URL: `http://${DESKTOP_HOST}:${this.config.apiPort}`
    }, path.dirname(this.paths.webEntry));
  }

  private spawnNode(name: ManagedProcessName, entry: string, env: NodeJS.ProcessEnv, cwd = this.paths.appRoot) {
    const logger = createLogger(this.paths.logsDir, name);
    const child = spawn(process.execPath, [entry], {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true
    });
    pipeLog(child.stdout, logger);
    pipeLog(child.stderr, logger, "[stderr] ");
    child.once("exit", (code, signal) => {
      logger.write(`${name} exited code=${code ?? "null"} signal=${signal ?? "null"}`);
      this.processes.delete(name);
    });
    this.processes.set(name, { name, process: child, logger });
    this.desktopLogger.write(`Started ${name}: pid=${child.pid ?? "unknown"} entry=${entry}`);
  }

  private async stopProcess(name: ManagedProcessName) {
    const managed = this.processes.get(name);
    if (!managed) return;
    await terminateProcess(managed.process);
    managed.logger.close();
    this.processes.delete(name);
  }

  private async stopStartedProcesses() {
    await Promise.all(Array.from(this.processes.keys()).map((name) => this.stopProcess(name)));
  }

  private commonEnv(): NodeJS.ProcessEnv {
    return {
      ...process.env,
      ELECTRON_RUN_AS_NODE: "1",
      NODE_ENV: "production",
      DESKTOP_MODE: "true",
      LOCAL_AUTH_TOKEN: this.config.localAuthToken,
      DATABASE_URL: this.config.databaseUrl,
      REDIS_URL: this.config.redisUrl,
      DEFAULT_LLM_PROVIDER: this.config.provider,
      AI_CC_BASE_URL: this.config.aiCcBaseUrl,
      AI_CC_API_KEY: this.config.aiCcApiKey,
      AI_CC_MODEL: this.config.provider === "ai_cc" ? this.config.model : this.config.aiCcModel,
      LOCAL_OPENAI_BASE_URL: `${this.config.ollamaUrl.replace(/\/$/, "")}/v1`,
      LOCAL_OPENAI_API_KEY: "ollama",
      OLLAMA_BASE_URL: this.config.ollamaUrl,
      LOCAL_OPENAI_MODEL: this.config.provider === "local" ? this.config.model : this.config.ollamaModel,
      LOCAL_OPENAI_FALLBACK_MODEL: this.config.provider === "local" ? this.config.fallbackModel : this.config.ollamaFallbackModel,
      LOCAL_OPENAI_THINK: String(this.config.provider === "local" ? this.config.think : this.config.ollamaThink),
      DEVOPS_AGENT_DATA_DIR: this.config.dataDirectory,
      DEVOPS_AGENT_LOGS_DIR: this.paths.logsDir
    };
  }

  private requireEntry(label: string, entry: string) {
    if (!existsSync(entry)) {
      throw new Error(`${label} runtime artifact not found: ${entry}. Run npm run build:all first.`);
    }
  }

  private async waitForHttp(name: string, url: string, token?: string) {
    const started = Date.now();
    while (Date.now() - started < 30000) {
      const result = await httpCheck(name, url, token);
      if (result.status === "ok") return;
      await delay(600);
    }
    throw new Error(`${name} did not become healthy at ${url}`);
  }
}

function terminateProcess(child: ChildProcess) {
  return new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.killed) return resolve();
    const timeout = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // Process may already be gone.
      }
      resolve();
    }, 5000);
    child.once("exit", () => {
      clearTimeout(timeout);
      resolve();
    });
    try {
      child.kill(process.platform === "win32" ? undefined : "SIGTERM");
    } catch {
      clearTimeout(timeout);
      resolve();
    }
  });
}

function delay(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
