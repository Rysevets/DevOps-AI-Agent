import type { ToolCallRequest, ToolCallResult } from "@devops-agent/shared";

export class JenkinsTool {
  name = "jenkins";
  description = "Jenkins planning/generation adapter placeholder; API mutations require approval in production adapter.";

  async execute(request: ToolCallRequest): Promise<ToolCallResult> {
    if (request.action === "validate_jenkinsfile") {
      return { ok: true, status: "executed", risk: "READ_ONLY", output: "Jenkinsfile syntax validation placeholder: integrate Jenkinsfile Runner in production." };
    }
    return { ok: false, status: "blocked", risk: "READ_ONLY", error: `Unsupported jenkins action: ${request.action}` };
  }
}
