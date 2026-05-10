import { mkdir, readFile, readdir, rename, stat, writeFile } from "node:fs/promises";
import { extname, isAbsolute, resolve } from "node:path";
import type { ToolCallRequest, ToolCallResult } from "@devops-agent/shared";
import { config } from "../../config.js";
import { redactSecrets } from "../../utils/redact.js";
import { CommandTool } from "../commandTool.js";

export class FilesystemTool extends CommandTool {
  name = "filesystem";
  description = "Lists and reads workspace files; writes/edits/deletes require approval and diff preview.";

  async execute(request: ToolCallRequest): Promise<ToolCallResult> {
    const capabilityBlock = this.localRunner.guardTool(this.name);
    if (capabilityBlock) return capabilityBlock;
    const rawPath = String(request.input.path ?? ".");
    const path = isAbsolute(rawPath) ? resolve(rawPath) : resolve(config.agentWorkspace, rawPath);
    if (request.action === "list_dir") {
      const guard = this.localRunner.guardWorkspace(path, "read");
      if (guard) return guard;
      const entries = await readdir(path, { withFileTypes: true });
      const rows = await Promise.all(entries.slice(0, 500).map(async (entry) => {
        const fullPath = resolve(path, entry.name);
        const info = await stat(fullPath).catch(() => null);
        return `${entry.isDirectory() ? "d" : "-"} ${String(info?.size ?? 0).padStart(10)} ${entry.name}`;
      }));
      return { ok: true, status: "executed", risk: "READ_ONLY", output: rows.join("\n") };
    }
    if (request.action === "read_file") {
      const guard = this.localRunner.guardWorkspace(path, "read");
      if (guard) return guard;
      const content = await readFile(path, "utf8");
      return { ok: true, status: "executed", risk: "READ_ONLY", output: redactSecrets(content.slice(0, 200_000)) };
    }
    if (request.action === "analyze_downloads") {
      const guard = this.localRunner.guardWorkspace(path, "read");
      if (guard) return guard;
      const plan = await buildDownloadsPlan(path);
      return { ok: true, status: "executed", risk: "READ_ONLY", output: renderDownloadsPlan(plan, "analysis") };
    }
    if (request.action === "organize_downloads") {
      const guard = this.localRunner.guardWorkspace(path, "write");
      if (guard) return guard;
      const plan = await buildDownloadsPlan(path);
      if (request.input.__approved !== true) {
        const command = `filesystem organize_downloads ${shellQuote(path)}`;
        const approval = await this.permissionEngine.authorizeShellCommand(
          {
            ...request,
            tool: this.name,
            action: request.action,
            input: {
              ...request.input,
              path,
              __approvalPreview: {
                reason: "Sort Downloads into typed folders without deleting files",
                target: path,
                diff: renderDownloadsPlan(plan, "diff")
              }
            }
          },
          command
        );
        if (!approval.allowed) {
          return {
            ...approval,
            preview: {
              command,
              reason: "Sort Downloads into typed folders without deleting files",
              risk: "WRITE",
              target: path,
              diff: renderDownloadsPlan(plan, "diff"),
              masked: false
            }
          };
        }
      }
      const result = await applyDownloadsPlan(plan);
      return { ok: true, status: "executed", risk: "WRITE", output: result };
    }
    if (request.action === "create_directory_with_confirmation") {
      const guard = this.localRunner.guardWorkspace(path, "write");
      if (guard) return guard;
      if (request.input.__approved !== true) {
        const command = `filesystem create_directory ${shellQuote(path)}`;
        const approval = await this.permissionEngine.authorizeShellCommand(
          {
            ...request,
            tool: this.name,
            action: request.action,
            input: {
              ...request.input,
              path,
              __approvalPreview: {
                reason: "Create a directory",
                target: path,
                diff: `+ ${path}/`
              }
            }
          },
          command
        );
        if (!approval.allowed) {
          return {
            ...approval,
            preview: {
              command,
              reason: "Create a directory",
              risk: "CREATE",
              target: path,
              diff: `+ ${path}/`,
              masked: false
            }
          };
        }
      }
      await mkdir(path, { recursive: true });
      return { ok: true, status: "executed", risk: "CREATE", output: `Directory created: ${path}` };
    }
    if (request.action === "write_text_file_with_confirmation") {
      const guard = this.localRunner.guardWorkspace(path, "write");
      if (guard) return guard;
      const content = String(request.input.content ?? "");
      const command = `filesystem write_text_file ${shellQuote(path)}`;
      const diff = [`+ ${path}`, ...content.split(/\r?\n/).map((line) => `+ ${line}`)].join("\n");
      if (request.input.__approved !== true) {
        const approval = await this.permissionEngine.authorizeShellCommand(
          {
            ...request,
            tool: this.name,
            action: request.action,
            input: {
              ...request.input,
              path,
              __approvalPreview: {
                reason: "Create or overwrite a text file",
                target: path,
                diff
              }
            }
          },
          command
        );
        if (!approval.allowed) {
          return {
            ...approval,
            preview: {
              command,
              reason: "Create or overwrite a text file",
              risk: "CREATE",
              target: path,
              diff,
              masked: false
            }
          };
        }
      }
      await mkdir(resolve(path, ".."), { recursive: true });
      await writeFile(path, content, "utf8");
      return { ok: true, status: "executed", risk: "CREATE", output: `Text file written: ${path}` };
    }
    if (request.action === "write_file_with_confirmation") {
      const guard = this.localRunner.guardWorkspace(path, "write");
      if (guard) return guard;
      return this.runCommand(request, `mkdir -p ${shellQuote(resolve(path, ".."))} && tee ${shellQuote(path)} >/dev/null`, { cwd: config.agentWorkspace });
    }
    if (request.action === "delete_file_with_confirmation") {
      const guard = this.localRunner.guardWorkspace(path, "write");
      if (guard) return guard;
      return this.runCommand(request, `rm -rf ${shellQuote(path)}`, { cwd: config.agentWorkspace });
    }
    return { ok: false, status: "blocked", risk: "READ_ONLY", error: `Unsupported filesystem action: ${request.action}` };
  }
}

function shellQuote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

interface DownloadsMove {
  name: string;
  from: string;
  to: string;
  category: string;
}

interface DownloadsPlan {
  root: string;
  folders: string[];
  moves: DownloadsMove[];
  skipped: string[];
}

const categoryExtensions: Record<string, string[]> = {
  Documents: [".pdf", ".doc", ".docx", ".odt", ".rtf", ".txt", ".md", ".csv", ".xls", ".xlsx", ".ppt", ".pptx"],
  Archives: [".zip", ".rar", ".7z", ".tar", ".gz", ".tgz", ".bz2", ".xz"],
  Images: [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".tiff"],
  Audio: [".mp3", ".wav", ".ogg", ".flac", ".m4a", ".aac"],
  Video: [".mp4", ".mkv", ".mov", ".avi", ".webm"],
  Installers: [".deb", ".rpm", ".appimage", ".run", ".msi", ".exe", ".dmg", ".pkg"],
  Code: [".js", ".ts", ".tsx", ".jsx", ".py", ".sh", ".sql", ".json", ".yml", ".yaml", ".toml", ".ini", ".conf", ".html", ".css", ".dockerfile"]
};

const targetFolders = [...Object.keys(categoryExtensions), "Projects", "Other"];
const sensitiveName = /(\.env|credential|credentials|secret|token|private[_ -]?key|id_rsa|id_ed25519|парол|ключ)/i;

async function buildDownloadsPlan(root: string): Promise<DownloadsPlan> {
  const entries = await readdir(root, { withFileTypes: true });
  const existingTargetFolders = new Set(targetFolders);
  const moves: DownloadsMove[] = [];
  const skipped: string[] = [];

  for (const entry of entries) {
    if (entry.name.startsWith(".")) {
      skipped.push(`${entry.name} - hidden`);
      continue;
    }
    if (existingTargetFolders.has(entry.name)) {
      skipped.push(`${entry.name} - target folder`);
      continue;
    }
    if (sensitiveName.test(entry.name)) {
      skipped.push(`${entry.name} - sensitive name, left in place`);
      continue;
    }

    const from = resolve(root, entry.name);
    const category = entry.isDirectory() ? await classifyDirectory(from) : classifyFile(entry.name);
    const to = await uniqueDestination(resolve(root, category), entry.name);
    if (from !== to) moves.push({ name: entry.name, from, to, category });
  }

  const folders = [...new Set(moves.map((move) => resolve(root, move.category)))].sort();
  return { root, folders, moves, skipped };
}

function classifyFile(name: string) {
  const lower = name.toLowerCase();
  const extension = extname(lower);
  for (const [category, extensions] of Object.entries(categoryExtensions)) {
    if (extensions.includes(extension) || (category === "Code" && lower === "dockerfile")) return category;
  }
  return "Other";
}

async function classifyDirectory(path: string) {
  const names = new Set((await readdir(path).catch(() => [])).map((name) => name.toLowerCase()));
  if (names.has(".git") || names.has("package.json") || names.has("pyproject.toml") || names.has("docker-compose.yml") || names.has("compose.yml") || names.has("go.mod")) {
    return "Projects";
  }
  return "Other";
}

async function uniqueDestination(folder: string, name: string) {
  let candidate = resolve(folder, name);
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const extension = dot > 0 ? name.slice(dot) : "";
  for (let index = 1; await exists(candidate); index += 1) {
    candidate = resolve(folder, `${base} (${index})${extension}`);
  }
  return candidate;
}

async function exists(path: string) {
  return stat(path).then(() => true).catch(() => false);
}

async function applyDownloadsPlan(plan: DownloadsPlan) {
  for (const folder of plan.folders) await mkdir(folder, { recursive: true });
  const completed: string[] = [];
  for (const move of plan.moves) {
    await rename(move.from, move.to);
    completed.push(`${move.name} -> ${move.category}/`);
  }
  return renderDownloadsPlan({ ...plan, moves: plan.moves.filter((move) => completed.some((line) => line.startsWith(`${move.name} ->`))) }, "applied", completed);
}

function renderDownloadsPlan(plan: DownloadsPlan, mode: "analysis" | "diff" | "applied", completed: string[] = []) {
  const prefix = mode === "diff" ? "+ " : "";
  const lines =
    mode === "applied"
      ? [
          `Downloads root: ${plan.root}`,
          `Created folders: ${plan.folders.length ? plan.folders.map((folder) => folder.replace(`${plan.root}/`, "")).join(", ") : "none"}`,
          `Moved files/directories: ${completed.length}`
        ]
      : [
          `READ_ONLY analysis. No files were changed.`,
          `Downloads root: ${plan.root}`,
          `Folders that would be created after approval: ${plan.folders.length ? plan.folders.map((folder) => folder.replace(`${plan.root}/`, "")).join(", ") : "none"}`,
          `Files/directories that would be moved after approval: ${plan.moves.length}`,
          ...plan.moves.map((move) => `${prefix}${move.name} -> ${move.category}/`)
        ];
  if (completed.length > 0) {
    lines.push(...completed.map((item) => `- ${item}`));
  }
  lines.push(`Skipped: ${plan.skipped.length}`, ...plan.skipped.map((item) => `${mode === "diff" ? "  " : "- "}${item}`));
  return lines.join("\n");
}
