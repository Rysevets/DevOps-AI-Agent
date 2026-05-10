import type { ToolCallRequest, ToolCallResult } from "@devops-agent/shared";
import { CommandTool } from "../commandTool.js";

export class KubernetesTool extends CommandTool {
  name = "kubernetes";
  description = "kubectl get/describe/logs read-only support; apply/delete/rollout require approvals.";

  async execute(request: ToolCallRequest): Promise<ToolCallResult> {
    const namespace = request.input.namespace ? `-n ${quote(String(request.input.namespace))}` : "";
    const resource = quote(String(request.input.resource ?? "pods"));
    const map: Record<string, string> = {
      get: `kubectl ${namespace} get ${resource} -o wide`,
      describe: `kubectl ${namespace} describe ${resource}`,
      logs: `kubectl ${namespace} logs ${quote(String(request.input.pod ?? ""))} --tail=${Number(request.input.tail ?? 200)}`,
      apply: `kubectl ${namespace} apply -f ${quote(String(request.input.file ?? ""))}`,
      delete: `kubectl ${namespace} delete ${resource} ${quote(String(request.input.name ?? ""))}`
    };
    const command = map[request.action];
    if (!command) return { ok: false, status: "blocked", risk: "READ_ONLY", error: `Unsupported kubernetes action: ${request.action}` };
    return this.runCommand(request, command);
  }
}

function quote(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
