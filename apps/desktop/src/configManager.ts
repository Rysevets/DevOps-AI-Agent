import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import path from "node:path";
import { createLocalAuthToken, DESKTOP_HOST } from "./security.js";
import type { RuntimePaths } from "./runtimePaths.js";

export type RuntimeMode = "power" | "portable";

export type DesktopConfig = {
  version: 1;
  runtimeMode: RuntimeMode;
  setupCompleted: boolean;
  host: typeof DESKTOP_HOST;
  apiPort?: number;
  webPort?: number;
  localAuthToken: string;
  dataDirectory: string;
  logsDirectory: string;
  databaseUrl: string;
  redisUrl: string;
  ollamaUrl: string;
  provider: string;
  model: string;
  fallbackModel: string;
  think: boolean;
  firstWorkspaceName: string;
  defaultServerTarget: string;
  defaultSshTarget: string;
};

export function loadDesktopConfig(paths: RuntimePaths): DesktopConfig {
  const file = configPath(paths);
  if (!existsSync(file)) {
    const created = defaultConfig(paths);
    saveDesktopConfig(paths, created);
    return created;
  }
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<DesktopConfig>;
    return {
      ...defaultConfig(paths),
      ...parsed,
      version: 1,
      host: DESKTOP_HOST,
      localAuthToken: parsed.localAuthToken || createLocalAuthToken()
    };
  } catch {
    const created = defaultConfig(paths);
    saveDesktopConfig(paths, created);
    return created;
  }
}

export function saveDesktopConfig(paths: RuntimePaths, config: DesktopConfig) {
  if (!existsSync(paths.configDir)) mkdirSync(paths.configDir, { recursive: true });
  const file = configPath(paths);
  writeFileSync(file, JSON.stringify(config, null, 2));
  try {
    chmodSync(file, 0o600);
  } catch {
    // Best-effort on Windows and restricted filesystems.
  }
}

export function updateDesktopConfig(paths: RuntimePaths, current: DesktopConfig, patch: Partial<DesktopConfig>) {
  const next: DesktopConfig = {
    ...current,
    ...patch,
    version: 1,
    host: DESKTOP_HOST,
    localAuthToken: patch.localAuthToken || current.localAuthToken || createLocalAuthToken(),
    runtimeMode: patch.runtimeMode === "portable" ? "portable" : "power",
    think: Boolean(patch.think ?? current.think)
  };
  saveDesktopConfig(paths, next);
  return next;
}

function defaultConfig(paths: RuntimePaths): DesktopConfig {
  return {
    version: 1,
    runtimeMode: "power",
    setupCompleted: false,
    host: DESKTOP_HOST,
    localAuthToken: createLocalAuthToken(),
    dataDirectory: path.join(paths.userDataDir, "data"),
    logsDirectory: paths.logsDir,
    databaseUrl: "postgres://devops:devops@127.0.0.1:5432/devops_agent",
    redisUrl: "redis://127.0.0.1:6379",
    ollamaUrl: "http://127.0.0.1:11434",
    provider: "local",
    model: "devops-qwen36",
    fallbackModel: "qwen3-coder:30b-a3b-q4_K_M",
    think: false,
    firstWorkspaceName: "",
    defaultServerTarget: "",
    defaultSshTarget: ""
  };
}

function configPath(paths: RuntimePaths) {
  return path.join(paths.configDir, "desktop-config.json");
}
