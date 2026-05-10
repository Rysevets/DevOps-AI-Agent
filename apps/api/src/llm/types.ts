import type { LLMEvent, ModelInfo } from "@devops-agent/shared";

export interface LlmMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
}

export interface LlmRequest {
  provider?: string;
  model?: string;
  messages: LlmMessage[];
  tools?: unknown[];
}

export interface LlmProvider {
  name: string;
  streamChat(messages: LlmMessage[], tools?: unknown[], options?: Record<string, unknown>): AsyncGenerator<LLMEvent>;
  getModels(): Promise<ModelInfo[]>;
  complete(request: LlmRequest): Promise<string>;
  stream(request: LlmRequest): AsyncIterable<string>;
}
