export interface ToolDefinition<I = Record<string, unknown>, O = unknown> {
  name: string;
  description: string;
  inputSchema?: unknown;
  execute(input: I): Promise<O>;
}

export interface ProviderDefinition {
  name: string;
  type: "openai_compatible" | "anthropic" | "ollama" | "custom";
  baseUrl: string;
  apiKeyEnv?: string;
  defaultModel: string;
}

export interface MemoryAdapter {
  save(scope: string, content: string, metadata?: Record<string, unknown>): Promise<void>;
  retrieve(query: string, limit?: number): Promise<Array<{ content: string; score?: number; metadata?: Record<string, unknown> }>>;
}

export interface PolicyAdapter {
  decide(action: { command?: string; tool: string; input: Record<string, unknown> }): Promise<{ allowed: boolean; reason: string }>;
}
