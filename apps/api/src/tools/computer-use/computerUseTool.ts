import { access, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { chromium, type Browser, type Page } from "playwright-core";
import type { ToolCallRequest, ToolCallResult } from "@devops-agent/shared";
import { config } from "../../config.js";
import { LocalRunner } from "../../runtime/localRunner.js";
import { PermissionEngine } from "../../permissions/permissionEngine.js";

interface ComputerSession {
  browser: Browser;
  page: Page;
}

const sessions = new Map<string, ComputerSession>();

export class ComputerUseTool {
  name = "computer_use";
  description = "Controlled browser computer-use plugin: screenshot/get_state are read-only; open/click/type/key require approval.";

  constructor(private readonly localRunner = new LocalRunner(), private readonly permissionEngine = new PermissionEngine()) {}

  async execute(request: ToolCallRequest): Promise<ToolCallResult> {
    const capabilityBlock = this.localRunner.guardTool(this.name);
    if (capabilityBlock) return capabilityBlock;

    if (request.action === "get_state") {
      const page = await this.getPage(request);
      return {
        ok: true,
        status: "executed",
        risk: "READ_ONLY",
        output: JSON.stringify({ url: page.url(), title: await page.title(), viewport: page.viewportSize() }, null, 2)
      };
    }

    if (request.action === "screenshot") {
      const page = await this.getPage(request);
      const path = resolve(config.agentWorkspace, String(request.input.path ?? `artifacts/computer-use-${Date.now()}.png`));
      const pathBlock = this.localRunner.guardWorkspace(path, "write");
      if (pathBlock) return pathBlock;
      await mkdir(dirname(path), { recursive: true });
      await page.screenshot({ path, fullPage: Boolean(request.input.fullPage ?? false) });
      return { ok: true, status: "executed", risk: "READ_ONLY", output: `Screenshot saved: ${path}` };
    }

    const approved = request.input.__approved === true;
    const approval = approved ? null : await this.permissionEngine.authorizeShellCommand({ ...request, tool: this.name, action: request.action }, this.describeAction(request));
    if (approval && !approval.allowed) return approval;
    const risk = approval?.risk ?? "WRITE";

    const page = await this.getPage(request);
    try {
      if (request.action === "open_url") {
        const url = String(request.input.url ?? "");
        if (!url) return blocked("url is required");
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: Number(request.input.timeoutMs ?? 30_000) });
        return { ok: true, status: "executed", risk, output: `Opened ${page.url()}` };
      }
      if (request.action === "click") {
        await page.mouse.click(Number(request.input.x), Number(request.input.y));
        return { ok: true, status: "executed", risk, output: `Clicked at ${request.input.x},${request.input.y}` };
      }
      if (request.action === "type") {
        await page.keyboard.type(String(request.input.text ?? ""), { delay: Number(request.input.delayMs ?? 10) });
        return { ok: true, status: "executed", risk, output: "Typed text" };
      }
      if (request.action === "key") {
        await page.keyboard.press(String(request.input.key ?? "Enter"));
        return { ok: true, status: "executed", risk, output: `Pressed ${request.input.key ?? "Enter"}` };
      }
      if (request.action === "close") {
        const sessionId = request.sessionId;
        const session = sessions.get(sessionId);
        await session?.browser.close();
        sessions.delete(sessionId);
        return { ok: true, status: "executed", risk, output: "Computer-use browser session closed" };
      }
    } catch (error) {
      return { ok: false, status: "failed", risk, error: error instanceof Error ? error.message : String(error) };
    }

    return blocked(`Unsupported computer_use action: ${request.action}`);
  }

  private async getPage(request: ToolCallRequest) {
    const sessionId = request.sessionId;
    const existing = sessions.get(sessionId);
    if (existing) return existing.page;

    const executablePath = await findChromeExecutable();
    const browser = await chromium.launch({
      executablePath,
      headless: process.env.COMPUTER_USE_HEADLESS !== "false",
      args: ["--no-first-run", "--disable-dev-shm-usage"]
    });
    const page = await browser.newPage({ viewport: { width: Number(process.env.COMPUTER_USE_VIEWPORT_WIDTH ?? 1280), height: Number(process.env.COMPUTER_USE_VIEWPORT_HEIGHT ?? 800) } });
    sessions.set(sessionId, { browser, page });
    return page;
  }

  private describeAction(request: ToolCallRequest) {
    const detail = JSON.stringify(request.input);
    return `computer_use ${request.action} ${detail}`;
  }
}

async function findChromeExecutable() {
  const candidates = [
    process.env.COMPUTER_USE_BROWSER_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser"
  ].filter(Boolean) as string[];
  for (const candidate of candidates) {
    if (await exists(candidate)) return candidate;
  }
  throw new Error("No Chrome/Chromium executable found. Set COMPUTER_USE_BROWSER_PATH.");
}

async function exists(path: string) {
  return access(path).then(() => true).catch(() => false);
}

function blocked(error: string): ToolCallResult {
  return { ok: false, status: "blocked", risk: "READ_ONLY", error };
}
