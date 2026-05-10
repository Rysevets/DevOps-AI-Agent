import { execa } from "execa";
import type { ToolCallRequest, ToolCallResult } from "@devops-agent/shared";
import { PermissionEngine } from "../permissions/permissionEngine.js";
import { query } from "../db/pool.js";
import { redactSecrets } from "../utils/redact.js";
import type { AgentTool } from "./types.js";
import { LocalRunner } from "../runtime/localRunner.js";

export abstract class CommandTool implements AgentTool {
  abstract name: string;
  abstract description: string;
  abstract execute(input: ToolCallRequest): Promise<ToolCallResult>;

  constructor(protected readonly permissionEngine = new PermissionEngine(), protected readonly localRunner = new LocalRunner()) {}

  protected async runCommand(request: ToolCallRequest, command: string, options: { cwd?: string; timeoutMs?: number; allowOutsideWorkspacePaths?: boolean; stdin?: string } = {}): Promise<ToolCallResult> {
    const capabilityBlock = this.localRunner.guardTool(this.name);
    if (capabilityBlock) return capabilityBlock;
    const cwd = options.cwd ?? process.cwd();
    const workspaceBlock = this.localRunner.guardWorkspace(cwd, "execute");
    if (workspaceBlock) return workspaceBlock;
    if (!options.allowOutsideWorkspacePaths) {
      const pathBlock = this.localRunner.guardCommandPaths(command);
      if (pathBlock) return pathBlock;
    }
    const authorization = await this.permissionEngine.authorizeShellCommand({ ...request, tool: this.name }, command);
    if (!authorization.allowed) return authorization;

    try {
      const result = await execa(command, {
        shell: true,
        cwd,
        timeout: options.timeoutMs ?? 120_000,
        reject: false,
        all: true,
        input: options.stdin,
        env: { ...process.env, FORCE_COLOR: "0" }
      });
      const output = redactSecrets(result.all ?? "");
      await query(
        `UPDATE command_runs SET status = $1, exit_code = $2, stdout = $3, stderr = $4, finished_at = now() WHERE id = $5`,
        [result.exitCode === 0 ? "succeeded" : "failed", result.exitCode, output, redactSecrets(result.stderr ?? ""), authorization.commandRunId]
      ).catch(() => undefined);
      return { ok: result.exitCode === 0, status: result.exitCode === 0 ? "executed" : "failed", risk: authorization.risk, output, commandRunId: authorization.commandRunId };
    } catch (error) {
      const message = redactSecrets(error instanceof Error ? error.message : String(error));
      return { ok: false, status: "failed", risk: authorization.risk, error: message, commandRunId: authorization.commandRunId };
    }
  }
}
