import type { ToolCallRequest, ToolCallResult } from "@devops-agent/shared";

export interface AgentTool {
  name: string;
  description: string;
  execute(input: ToolCallRequest): Promise<ToolCallResult>;
}
