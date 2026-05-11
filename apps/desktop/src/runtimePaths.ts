import { app } from "electron";
import { existsSync } from "node:fs";
import path from "node:path";

export type RuntimePaths = {
  appRoot: string;
  userDataDir: string;
  configDir: string;
  logsDir: string;
  tempDir: string;
  composeFile: string;
  apiEntry: string;
  workerEntry: string;
  webEntry: string;
};

export function resolveRuntimePaths(): RuntimePaths {
  const userDataDir = app.getPath("userData");
  const configDir = path.join(userDataDir, "config");
  const logsDir = path.join(userDataDir, "logs");
  const tempDir = path.join(userDataDir, "runtime");
  const packagedRuntime = path.join(process.resourcesPath, "runtime");
  const runtimeRoot = app.isPackaged && existsSync(packagedRuntime) ? packagedRuntime : findAppRoot();
  return {
    appRoot: runtimeRoot,
    userDataDir,
    configDir,
    logsDir,
    tempDir,
    composeFile: path.join(runtimeRoot, "docker-compose.yml"),
    apiEntry: path.join(runtimeRoot, "apps/api/dist/server.js"),
    workerEntry: path.join(runtimeRoot, "apps/worker/dist/worker/src/worker.js"),
    webEntry: app.isPackaged
      ? path.join(runtimeRoot, "apps/web/standalone/apps/web/server.js")
      : path.join(runtimeRoot, "apps/web/.next/standalone/apps/web/server.js")
  };
}

function findAppRoot() {
  const candidates = [
    path.resolve(__dirname, "../../.."),
    path.resolve(process.cwd(), "../.."),
    process.cwd()
  ];
  const found = candidates.find((candidate) => existsSync(path.join(candidate, "apps/api/package.json")) && existsSync(path.join(candidate, "apps/web/package.json")));
  if (!found) throw new Error("Unable to locate DevOps-AI-Agent app root");
  return found;
}
