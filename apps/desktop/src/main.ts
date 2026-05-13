import { app, BrowserWindow, clipboard, ipcMain, shell } from "electron";
import { appendFileSync, mkdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadDesktopConfig, updateDesktopConfig, type DesktopConfig } from "./configManager.js";
import { runHealthcheck, type HealthReport } from "./healthcheck.js";
import { ProcessManager } from "./processManager.js";
import { resolveRuntimePaths, type RuntimePaths } from "./runtimePaths.js";
import { setupWizardHtml } from "./setupWizard.js";

let mainWindow: BrowserWindow | null = null;
let processManager: ProcessManager | null = null;
let lastHealth: HealthReport | null = null;
let runtimePaths: RuntimePaths | null = null;
let currentConfig: DesktopConfig | null = null;

const gotLock = app.requestSingleInstanceLock();
bootstrapLog(`process started argv=${process.argv.join(" ")}`);
if (!gotLock) {
  bootstrapLog("single instance lock not acquired, exiting");
  app.quit();
  process.exit(0);
}

app.on("second-instance", () => {
  bootstrapLog("second instance requested");
  revealMainWindow();
});

app.whenReady().then(async () => {
  bootstrapLog("electron ready");
  mainWindow = createMainWindow();
  revealMainWindow();
  await loadStartupScreen();

  runtimePaths = resolveRuntimePaths();
  currentConfig = loadDesktopConfig(runtimePaths);
  processManager = new ProcessManager(runtimePaths, currentConfig);

  const result = await processManager.start();
  lastHealth = result.health;
  if (result.ok && result.url) {
    await mainWindow.loadURL(result.url);
  } else {
    await loadSetupWizard(result.error);
  }
  revealMainWindow();
}).catch((error) => {
  bootstrapLog(`fatal startup error: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
  if (mainWindow) {
    void mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(fatalErrorHtml(error))}`);
    revealMainWindow();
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

app.on("activate", () => {
  revealMainWindow();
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
    aiCcApiKey: config.aiCcApiKey ? "configured" : "",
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
    show: true,
    center: true,
    skipTaskbar: false,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  window.once("ready-to-show", () => revealMainWindow());
  window.on("show", () => bootstrapLog("main window show"));
  window.on("focus", () => bootstrapLog("main window focus"));
  window.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
    bootstrapLog(`window load failed code=${errorCode} url=${validatedURL} error=${errorDescription}`);
  });
  window.webContents.on("did-finish-load", () => bootstrapLog(`window loaded ${window.webContents.getURL()}`));

  window.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: "deny" };
  });
  if (!app.isPackaged && process.env.DEVOPS_AGENT_OPEN_DEVTOOLS === "true") {
    window.webContents.openDevTools({ mode: "detach" });
  }
  return window;
}

function revealMainWindow() {
  if (!mainWindow) {
    bootstrapLog("reveal requested but mainWindow is null");
    return;
  }
  if (mainWindow.isDestroyed()) {
    bootstrapLog("reveal requested but mainWindow is destroyed");
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.setSkipTaskbar(false);
  mainWindow.center();
  mainWindow.show();
  mainWindow.moveTop();
  mainWindow.focus();
  bootstrapLog(`reveal window visible=${mainWindow.isVisible()} minimized=${mainWindow.isMinimized()} focused=${mainWindow.isFocused()}`);
}

function bootstrapLog(message: string) {
  try {
    const logDir = path.join(os.homedir(), ".config", "@devops-agent", "desktop", "logs");
    mkdirSync(logDir, { recursive: true });
    appendFileSync(path.join(logDir, "bootstrap.log"), `[${new Date().toISOString()}] ${message}\n`);
  } catch {
    // Logging must never block app startup.
  }
}

function fatalErrorHtml(error: unknown) {
  const message = error instanceof Error ? error.stack ?? error.message : String(error);
  return `<!doctype html>
    <html lang="ru">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>DevOps Agent - ошибка запуска</title>
        <style>
          html, body { height:100%; margin:0; overflow:hidden; background:#090b0f; color:#d8dee9; }
          body { display:grid; place-items:center; font:13px/1.5 Inter, ui-sans-serif, system-ui, sans-serif; }
          section { width:min(720px, calc(100vw - 48px)); border:1px solid #4b2630; border-radius:8px; background:#11151c; padding:20px; }
          h1 { margin:0 0 10px; font-size:18px; color:#ff7b92; }
          pre { white-space:pre-wrap; overflow:auto; max-height:60vh; padding:12px; background:#070a0f; border:1px solid #26303c; border-radius:6px; color:#d8dee9; }
        </style>
      </head>
      <body>
        <section>
          <h1>DevOps Agent не смог запуститься</h1>
          <pre>${escapeHtml(message)}</pre>
        </section>
      </body>
    </html>`;
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (char) => {
    const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
    return entities[char] ?? char;
  });
}

async function loadStartupScreen() {
  if (!mainWindow) return;
  const html = `<!doctype html>
    <html lang="ru">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>DevOps Agent</title>
        <style>
          :root { color-scheme: dark; }
          html, body { height:100%; margin:0; overflow:hidden; background:#090b0f; color:#d8dee9; }
          body { display:grid; place-items:center; font:13px/1.5 Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
          .panel { width:min(520px, calc(100vw - 48px)); border:1px solid #26303c; border-radius:8px; background:#11151c; padding:20px; }
          h1 { margin:0 0 8px; font-size:18px; }
          p { margin:0; color:#8b95a5; }
          .bar { height:3px; margin-top:18px; overflow:hidden; border-radius:999px; background:#1a222d; }
          .bar::before { content:""; display:block; width:38%; height:100%; background:#44c7a1; animation:move 1.2s infinite ease-in-out; }
          @keyframes move { 0% { transform:translateX(-110%); } 100% { transform:translateX(280%); } }
        </style>
      </head>
      <body>
        <section class="panel">
          <h1>DevOps Agent запускается</h1>
          <p>Поднимаю локальный API, worker и web runtime. Если зависимость не готова, откроется мастер диагностики.</p>
          <div class="bar"></div>
        </section>
      </body>
    </html>`;
  await mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
}
