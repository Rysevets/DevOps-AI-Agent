import type { ToolCallRequest, ToolCallResult } from "@devops-agent/shared";

export interface McpToolServer {
  id: string;
  name: string;
  capabilities: string[];
  call(request: ToolCallRequest): Promise<ToolCallResult>;
}
