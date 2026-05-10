import OpenAI from "openai";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import type { LlmProvider, LlmRequest } from "./types.js";
import type { LLMEvent, ModelInfo } from "@devops-agent/shared";

export class OpenAiCompatibleProvider implements LlmProvider {
  private readonly client: OpenAI;

  constructor(
    public readonly name: string,
    private readonly baseURL: string,
    private readonly apiKey: string,
    private readonly defaultModel: string,
    private readonly fallbackModel = "",
    private readonly think?: boolean
  ) {
    this.client = new OpenAI({ baseURL, apiKey: apiKey || "missing" });
  }

  async complete(request: LlmRequest): Promise<string> {
    if (!this.apiKey && !this.baseURL.includes("localhost")) {
      return this.offlineFallback(request);
    }
    const messages = request.messages.map((message) => ({ role: message.role === "tool" ? "user" : message.role, content: message.content })) as ChatCompletionMessageParam[];
    if (this.shouldUseOllamaNativeChat()) {
      return this.completeWithOllama(request.model ?? this.defaultModel, messages);
    }
    const response = await this.createChatCompletion(request.model ?? this.defaultModel, messages);
    return response.choices[0]?.message?.content ?? "";
  }

  async *streamChat(messages: LlmRequest["messages"], tools: unknown[] = [], options: Record<string, unknown> = {}): AsyncGenerator<LLMEvent> {
    try {
      for await (const token of this.stream({ messages, tools, model: String(options.model ?? this.defaultModel) })) {
        yield { type: "token", data: token };
      }
      yield { type: "done", data: "ok" };
    } catch (error) {
      yield { type: "error", data: error instanceof Error ? error.message : String(error) };
    }
  }

  async getModels(): Promise<ModelInfo[]> {
    const models = [
      { id: this.defaultModel, name: this.defaultModel, provider: this.name, supportsStreaming: true, supportsTools: true }
    ];
    if (this.fallbackModel && this.fallbackModel !== this.defaultModel) {
      models.splice(1, 0, { id: this.fallbackModel, name: this.fallbackModel, provider: this.name, supportsStreaming: true, supportsTools: true });
    }
    if (this.name === "ai_cc") {
      for (const model of ["gpt-5.4-mini", "gpt-4o-mini"]) {
        if (!models.some((item) => item.id === model)) {
          models.push({ id: model, name: model, provider: this.name, supportsStreaming: true, supportsTools: true });
        }
      }
    }
    return models;
  }

  async *stream(request: LlmRequest): AsyncIterable<string> {
    if (!this.apiKey && !this.baseURL.includes("localhost")) {
      yield this.offlineFallback(request);
      return;
    }
    const messages = request.messages.map((message) => ({ role: message.role === "tool" ? "user" : message.role, content: message.content })) as ChatCompletionMessageParam[];
    if (this.shouldUseOllamaNativeChat()) {
      yield* this.streamWithOllama(request.model ?? this.defaultModel, messages);
      return;
    }
    const stream = await this.createChatStream(request.model ?? this.defaultModel, messages);
    for await (const part of stream) {
      const delta = part.choices[0]?.delta?.content;
      if (delta) yield delta;
    }
  }

  private async completeWithOllama(model: string, messages: ChatCompletionMessageParam[]) {
    try {
      const response = await this.ollamaChat(model, messages, false);
      return String(response.message?.content ?? "");
    } catch (error) {
      if (!this.shouldTryFallback(model)) throw error;
      const response = await this.ollamaChat(this.fallbackModel, messages, false);
      return String(response.message?.content ?? "");
    }
  }

  private async *streamWithOllama(model: string, messages: ChatCompletionMessageParam[]) {
    try {
      yield* this.ollamaChatStream(model, messages);
    } catch (error) {
      if (!this.shouldTryFallback(model)) throw error;
      yield* this.ollamaChatStream(this.fallbackModel, messages);
    }
  }

  private async createChatCompletion(model: string, messages: ChatCompletionMessageParam[]) {
    try {
      return await this.client.chat.completions.create({ model, messages });
    } catch (error) {
      if (!this.shouldTryFallback(model)) throw error;
      return this.client.chat.completions.create({ model: this.fallbackModel, messages });
    }
  }

  private async createChatStream(model: string, messages: ChatCompletionMessageParam[]) {
    try {
      return await this.client.chat.completions.create({ model, messages, stream: true });
    } catch (error) {
      if (!this.shouldTryFallback(model)) throw error;
      return this.client.chat.completions.create({ model: this.fallbackModel, messages, stream: true });
    }
  }

  private shouldTryFallback(model: string) {
    return Boolean(this.fallbackModel && model !== this.fallbackModel);
  }

  private shouldUseOllamaNativeChat() {
    return this.think === false && /(^|[/:])11434(\/|$)|ollama/i.test(this.baseURL);
  }

  private ollamaBaseURL() {
    return this.baseURL.replace(/\/v1\/?$/, "");
  }

  private async ollamaChat(model: string, messages: ChatCompletionMessageParam[], stream: false) {
    const response = await fetch(`${this.ollamaBaseURL()}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages, stream, think: this.think })
    });
    if (!response.ok) throw new Error(`Ollama chat failed with ${response.status}: ${await response.text()}`);
    return response.json() as Promise<{ message?: { content?: string } }>;
  }

  private async *ollamaChatStream(model: string, messages: ChatCompletionMessageParam[]) {
    const response = await fetch(`${this.ollamaBaseURL()}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, messages, stream: true, think: this.think })
    });
    if (!response.ok) throw new Error(`Ollama chat stream failed with ${response.status}: ${await response.text()}`);
    if (!response.body) return;

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";

      for (const line of lines) {
        if (!line.trim()) continue;
        const chunk = JSON.parse(line) as { message?: { content?: string } };
        if (chunk.message?.content) yield chunk.message.content;
      }
    }
  }

  private offlineFallback(request: LlmRequest) {
    const last = request.messages.at(-1)?.content ?? "";
    return [
      "LLM provider is not configured yet, so I prepared a deterministic local plan.",
      "",
      "Plan:",
      "1. Observe the target project/server state with read-only commands.",
      "2. Classify every requested action by risk.",
      "3. Ask approval before WRITE/CREATE/EDIT/DELETE/DEPLOY/INSTALL actions.",
      "4. Execute approved tools, verify output, summarize, and save memory.",
      "",
      `User request: ${last}`
    ].join("\n");
  }
}
