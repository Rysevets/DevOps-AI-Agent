import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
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
  serverSecretKey: string;
  dataDirectory: string;
  logsDirectory: string;
  databaseUrl: string;
  redisUrl: string;
  ollamaUrl: string;
  aiCcBaseUrl: string;
  aiCcApiKey: string;
  aiCcModel: string;
  ollamaModel: string;
  ollamaFallbackModel: string;
  ollamaThink: boolean;
  provider: string;
  model: string;
  fallbackModel: string;
  think: boolean;
  firstWorkspaceName: string;
  defaultServerTarget: string;
  defaultSshTarget: string;
};

export function loadDesktopConfig(paths: RuntimePaths): DesktopConfig {
  loadDesktopEnv(paths);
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
      localAuthToken: parsed.localAuthToken || createLocalAuthToken(),
      serverSecretKey: parsed.serverSecretKey || parsed.localAuthToken || createLocalAuthToken()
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
    serverSecretKey: patch.serverSecretKey || current.serverSecretKey || current.localAuthToken || createLocalAuthToken(),
    aiCcApiKey: patch.aiCcApiKey === "configured" ? current.aiCcApiKey : patch.aiCcApiKey ?? current.aiCcApiKey,
    ollamaThink: Boolean(patch.ollamaThink ?? current.ollamaThink),
    runtimeMode: patch.runtimeMode === "portable" ? "portable" : "power",
    think: Boolean(patch.think ?? current.think)
  };
  saveDesktopConfig(paths, next);
  return next;
}

function defaultConfig(paths: RuntimePaths): DesktopConfig {
  const envOllamaUrl = (process.env.OLLAMA_BASE_URL ?? process.env.LOCAL_OPENAI_BASE_URL ?? "http://127.0.0.1:11434").replace(/\/v1\/?$/, "");
  const ollamaModel = process.env.LOCAL_OPENAI_MODEL ?? "devops-qwen36";
  const ollamaFallbackModel = process.env.LOCAL_OPENAI_FALLBACK_MODEL ?? "qwen3-coder:30b-a3b-q4_K_M";
  const ollamaThink = process.env.LOCAL_OPENAI_THINK === "true";
  const aiCcModel = process.env.AI_CC_MODEL ?? "gpt-5.4-mini";
  const provider = process.env.DEFAULT_LLM_PROVIDER ?? "local";
  return {
    version: 1,
    runtimeMode: "power",
    setupCompleted: false,
    host: DESKTOP_HOST,
    localAuthToken: createLocalAuthToken(),
    serverSecretKey: createLocalAuthToken(),
    dataDirectory: path.join(paths.userDataDir, "data"),
    logsDirectory: paths.logsDir,
    databaseUrl: "postgres://devops:devops@127.0.0.1:5432/devops_agent",
    redisUrl: "redis://127.0.0.1:6379",
    ollamaUrl: envOllamaUrl,
    aiCcBaseUrl: process.env.AI_CC_BASE_URL ?? "https://api.ai.cc/v1",
    aiCcApiKey: process.env.AI_CC_API_KEY ?? "",
    aiCcModel,
    ollamaModel,
    ollamaFallbackModel,
    ollamaThink,
    provider,
    model: provider === "ai_cc" ? aiCcModel : ollamaModel,
    fallbackModel: ollamaFallbackModel,
    think: ollamaThink,
    firstWorkspaceName: "",
    defaultServerTarget: "",
    defaultSshTarget: ""
  };
}

function configPath(paths: RuntimePaths) {
  return path.join(paths.configDir, "desktop-config.json");
}

function loadDesktopEnv(paths: RuntimePaths) {
  const candidates = [
    path.join(paths.userDataDir, ".env"),
    path.join(paths.configDir, ".env"),
    path.join(paths.appRoot, ".env"),
    path.join(process.cwd(), ".env")
  ];
  for (const file of candidates) {
    if (existsSync(file)) dotenv.config({ path: file, override: false });
  }
}
