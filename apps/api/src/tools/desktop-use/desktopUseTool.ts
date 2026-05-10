import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { ToolCallRequest, ToolCallResult } from "@devops-agent/shared";
import { config } from "../../config.js";
import { LocalRunner } from "../../runtime/localRunner.js";
import { PermissionEngine } from "../../permissions/permissionEngine.js";
import { createDesktopAdapter } from "./desktopAdapters.js";

export class DesktopUseTool {
  name = "desktop_use";
  description = "Full desktop-use plugin with Linux/macOS/Windows adapters. Screenshots/state are read-only; click/type/key require approval.";

  constructor(private readonly localRunner = new LocalRunner(), private readonly permissionEngine = new PermissionEngine()) {}

  async execute(request: ToolCallRequest): Promise<ToolCallResult> {
    const capabilityBlock = this.localRunner.guardTool(this.name);
    if (capabilityBlock) return capabilityBlock;

    const adapter = createDesktopAdapter();
    if (request.action === "get_state") {
      return { ok: true, status: "executed", risk: "READ_ONLY", output: JSON.stringify(await adapter.getState(), null, 2) };
    }
    if (request.action === "screenshot") {
      const path = resolve(config.agentWorkspace, String(request.input.path ?? `artifacts/desktop-use-${Date.now()}.png`));
      const pathBlock = this.localRunner.guardWorkspace(path, "write");
      if (pathBlock) return pathBlock;
      await mkdir(dirname(path), { recursive: true });
      try {
        return { ok: true, status: "executed", risk: "READ_ONLY", output: await adapter.screenshot(path) };
      } catch (error) {
        return failed(error);
      }
    }

    const approved = request.input.__approved === true;
    const approval = approved ? null : await this.permissionEngine.authorizeShellCommand({ ...request, tool: this.name, action: request.action }, this.describeAction(request));
    if (approval && !approval.allowed) return approval;
    const risk = approval?.risk ?? "WRITE";

    try {
      if (request.action === "click") return { ok: true, status: "executed", risk, output: await adapter.click(Number(request.input.x), Number(request.input.y)) };
      if (request.action === "type") return { ok: true, status: "executed", risk, output: await adapter.typeText(String(request.input.text ?? "")) };
      if (request.action === "key") return { ok: true, status: "executed", risk, output: await adapter.key(String(request.input.key ?? "Enter")) };
      return { ok: false, status: "blocked", risk: "READ_ONLY", error: `Unsupported desktop_use action: ${request.action}` };
    } catch (error) {
      return { ...failed(error), risk };
    }
  }

  private describeAction(request: ToolCallRequest) {
    return `desktop_use ${request.action} ${JSON.stringify(request.input)}`;
  }
}

function failed(error: unknown): ToolCallResult {
  return { ok: false, status: "failed", risk: "READ_ONLY", error: error instanceof Error ? error.message : String(error) };
}
