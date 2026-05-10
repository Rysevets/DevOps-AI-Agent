import type { LlmMessage } from "../llm/types.js";
import { buildWorkflowTaskState } from "./taskState.js";

export interface SessionSummaryInput {
  previousSummary?: string | null;
  messages: LlmMessage[];
  toolResult?: string;
  maxChars?: number;
}

export function updateSessionSummary(input: SessionSummaryInput) {
  const maxChars = input.maxChars ?? 4000;
  const facts = [
    input.previousSummary ? `Previous summary:\n${input.previousSummary}` : "",
    summarizeMessages(input.messages),
    input.toolResult ? `Latest tool result:\n${input.toolResult}` : ""
  ].filter(Boolean);
  return compact(facts.join("\n\n"), maxChars);
}

export function inferTaskState(
  message: string,
  toolStatus?: string,
  context?: {
    commandRunId?: string;
    approvalId?: string;
    payload?: {
      tool?: string;
      action?: string;
      command?: string;
      input?: Record<string, unknown>;
    };
    output?: string;
  }
) {
  return buildWorkflowTaskState({
    message,
    status: toolStatus ?? null,
    commandRunId: context?.commandRunId,
    approvalId: context?.approvalId,
    payload: context?.payload,
    output: context?.output
  });
}

function summarizeMessages(messages: LlmMessage[]) {
  return messages
    .slice(-8)
    .map((message) => `${message.role}: ${message.content.slice(0, 700)}`)
    .join("\n");
}

function compact(value: string, maxChars: number) {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, 1200)}\n\n...[older context compacted]...\n\n${value.slice(-Math.max(800, maxChars - 1600))}`;
}
