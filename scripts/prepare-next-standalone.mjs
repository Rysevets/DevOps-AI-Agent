import { cpSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webRoot = path.join(root, "apps/web");
const standaloneWebRoot = path.join(webRoot, ".next/standalone/apps/web");

if (!existsSync(standaloneWebRoot)) {
  throw new Error(`Next standalone artifact not found: ${standaloneWebRoot}`);
}

const staticSource = path.join(webRoot, ".next/static");
const staticTarget = path.join(standaloneWebRoot, ".next/static");
if (existsSync(staticSource)) {
  mkdirSync(path.dirname(staticTarget), { recursive: true });
  cpSync(staticSource, staticTarget, { recursive: true });
}

const publicSource = path.join(webRoot, "public");
const publicTarget = path.join(standaloneWebRoot, "public");
if (existsSync(publicSource)) {
  cpSync(publicSource, publicTarget, { recursive: true });
}

console.log("Prepared Next standalone static assets for desktop runtime.");
