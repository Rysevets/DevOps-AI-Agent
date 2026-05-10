import type { ToolCallRequest, ToolCallResult } from "@devops-agent/shared";
import { buildLocalRunnerPolicy, guardCapability, guardCommandPaths, guardSshHost, guardWorkspace, sanitizePolicy, type LocalRunnerPolicy } from "./localRunnerPolicy.js";

export class LocalRunner {
  readonly policy: LocalRunnerPolicy;

  constructor(policy = buildLocalRunnerPolicy()) {
    this.policy = policy;
  }

  capabilities() {
    return Object.entries(this.policy.capabilities).map(([name, rule]) => ({
      name,
      enabled: rule.enabled,
      allowedHosts: rule.allowedHosts
    }));
  }

  policyView() {
    return sanitizePolicy(this.policy);
  }

  guardTool(capability: string): ToolCallResult | null {
    const decision = guardCapability(this.policy, capability);
    return decision.allowed ? null : blocked(decision.reason);
  }

  guardWorkspace(path: string, access: "read" | "write" | "execute"): ToolCallResult | null {
    const decision = guardWorkspace(this.policy, path, access);
    return decision.allowed ? null : blocked(decision.reason);
  }

  guardCommandPaths(command: string): ToolCallResult | null {
    const decision = guardCommandPaths(this.policy, command);
    return decision.allowed ? null : blocked(decision.reason);
  }

  guardSshHost(host: string): ToolCallResult | null {
    const decision = guardSshHost(this.policy, host);
    return decision.allowed ? null : blocked(decision.reason);
  }

  async executeToolCall(_request: ToolCallRequest): Promise<ToolCallResult> {
    return blocked("LocalRunner.executeToolCall is intentionally routed through typed tools in this MVP");
  }
}

function blocked(error: string): ToolCallResult {
  return { ok: false, status: "blocked", risk: "READ_ONLY", error };
}
