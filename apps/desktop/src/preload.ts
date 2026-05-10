import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("devopsAgent", {
  getRuntimeStatus: () => ipcRenderer.invoke("runtime:status"),
  getConfig: () => ipcRenderer.invoke("config:get"),
  saveConfig: (patch: Record<string, unknown>) => ipcRenderer.invoke("config:save", patch),
  runHealthcheck: () => ipcRenderer.invoke("runtime:healthcheck"),
  restartRuntime: () => ipcRenderer.invoke("runtime:restart"),
  openLogs: () => ipcRenderer.invoke("logs:open"),
  copyDiagnostics: () => ipcRenderer.invoke("diagnostics:copy"),
  testOllama: (url: string) => ipcRenderer.invoke("ollama:test", url)
});
