export type RiskLevel =
  | "READ_ONLY"
  | "WRITE"
  | "CREATE"
  | "EDIT"
  | "DELETE"
  | "DEPLOY"
  | "INSTALL"
  | "DESTRUCTIVE"
  | "DANGEROUS"
  | "SECRET_ACCESS"
  | "NETWORK_SCAN";

export type ApprovalStatus = "pending" | "approved" | "rejected" | "expired";

export type AgentState =
  | "IDLE"
  | "THINKING"
  | "PLANNING"
  | "WAITING_FOR_APPROVAL"
  | "RUNNING_COMMAND"
  | "READING_FILE"
  | "WRITING_FILE"
  | "ANALYZING_LOGS"
  | "DEPLOYING"
  | "ERROR"
  | "DONE";

export interface ToolCallRequest {
  tool: string;
  action: string;
  input: Record<string, unknown>;
  sessionId: string;
  userId: string;
  projectId?: string;
  traceId?: string;
}

export interface ToolCallResult {
  ok: boolean;
  status: "executed" | "approval_required" | "blocked" | "failed";
  risk: RiskLevel;
  output?: string;
  error?: string;
  approvalId?: string;
  commandRunId?: string;
  traceId?: string;
  preview?: ActionPreview;
}

export interface ActionPreview {
  command?: string;
  reason: string;
  risk: RiskLevel;
  target?: string;
  diff?: string;
  strongConfirmationPhrase?: string;
  masked: boolean;
}

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "tool" | "system";
  content: string;
  createdAt: string;
}

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
  contextWindow?: number;
  supportsTools?: boolean;
  supportsStreaming?: boolean;
}

export interface LLMEvent {
  type: "token" | "tool_call" | "message" | "error" | "done";
  data: unknown;
}

export interface PolicyDecision {
  allowed: boolean;
  reason: string;
  requiresApproval: boolean;
  requiresStrongApproval: boolean;
  masked: boolean;
}

export * from "./playbooks.js";
