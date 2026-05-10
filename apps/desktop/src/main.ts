import { app, BrowserWindow, clipboard, ipcMain, shell } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadDesktopConfig, updateDesktopConfig, type DesktopConfig } from "./configManager.js";
import { runHealthcheck, type HealthReport } from "./healthcheck.js";
import { ProcessManager } from "./processManager.js";
import { resolveRuntimePaths, type RuntimePaths } from "./runtimePaths.js";
import { setupWizardHtml } from "./setupWizard.js";

const dirname = path.dirname(fileURLToPath(import.meta.url));
let mainWindow: BrowserWindow | null = null;
let processManager: ProcessManager | null = null;
let lastHealth: HealthReport | null = null;
let runtimePaths: RuntimePaths | null = null;
let currentConfig: DesktopConfig | null = null;

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();

app.on("second-instance", () => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

app.whenReady().then(async () => {
  runtimePaths = resolveRuntimePaths();
  currentConfig = loadDesktopConfig(runtimePaths);
  processManager = new ProcessManager(runtimePaths, currentConfig);
  mainWindow = createMainWindow();

  const result = await processManager.start();
  lastHealth = result.health;
  if (result.ok && result.url) {
    await mainWindow.loadURL(result.url);
  } else {
    await loadSetupWizard(result.error);
  }
});

app.on("before-quit", async (event) => {
  if (!processManager) return;
  event.preventDefault();
  const manager = processManager;
  processManager = null;
  await manager.stop();
  app.exit(0);
});

app.on("window-all-closed", () => {
  app.quit();
});

ipcMain.handle("runtime:status", async () => lastHealth);
ipcMain.handle("config:get", async () => {
  if (!runtimePaths || !currentConfig) return null;
  return { config: publicConfig(currentConfig), paths: runtimePaths };
});
ipcMain.handle("config:save", async (_event, patch: Partial<DesktopConfig>) => {
  if (!runtimePaths || !currentConfig) return { ok: false, error: "Runtime paths are not initialized" };
  currentConfig = updateDesktopConfig(runtimePaths, currentConfig, patch);
  return { ok: true, config: publicConfig(currentConfig) };
});
ipcMain.handle("runtime:healthcheck", async () => {
  if (!currentConfig) return null;
  lastHealth = await runHealthcheck(currentConfig);
  return lastHealth;
});
ipcMain.handle("runtime:restart", async () => {
  if (!runtimePaths || !currentConfig || !mainWindow) return { ok: false, error: "Runtime manager is not initialized" };
  if (processManager) await processManager.stop();
  processManager = new ProcessManager(runtimePaths, currentConfig);
  const result = await processManager.start();
  lastHealth = result.health;
  if (result.ok && result.url) await mainWindow.loadURL(result.url);
  else await loadSetupWizard(result.error);
  return result;
});
ipcMain.handle("logs:open", async () => {
  if (!runtimePaths) return { ok: false, error: "Runtime paths are not initialized" };
  const error = await shell.openPath(runtimePaths.logsDir);
  return { ok: !error, error };
});
ipcMain.handle("diagnostics:copy", async () => {
  const payload = {
    generatedAt: new Date().toISOString(),
    config: currentConfig ? publicConfig(currentConfig) : null,
    health: lastHealth,
    paths: runtimePaths
  };
  clipboard.writeText(JSON.stringify(payload, null, 2));
  return { ok: true };
});
ipcMain.handle("ollama:test", async (_event, url: string) => {
  try {
    const response = await fetch(`${url.replace(/\/$/, "")}/api/tags`, { signal: AbortSignal.timeout(5000) });
    const text = await response.text();
    return { ok: response.ok, status: response.status, message: text.slice(0, 800) };
  } catch (error) {
    return { ok: false, status: 0, message: error instanceof Error ? error.message : String(error) };
  }
});

async function loadSetupWizard(error?: string) {
  if (!mainWindow || !runtimePaths || !currentConfig || !lastHealth) return;
  await mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(setupWizardHtml(lastHealth, currentConfig, runtimePaths, error))}`);
}

function publicConfig(config: DesktopConfig) {
  return {
    ...config,
    localAuthToken: config.localAuthToken ? "configured" : ""
  };
}

function createMainWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1100,
    minHeight: 720,
    title: "DevOps Agent",
    backgroundColor: "#090b0f",
    show: false,
    webPreferences: {
      preload: path.join(dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  window.once("ready-to-show", () => window.show());
  window.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });
  if (!app.isPackaged && process.env.DEVOPS_AGENT_OPEN_DEVTOOLS === "true") {
    window.webContents.openDevTools({ mode: "detach" });
  }
  return window;
}
