import { config } from "../config.js";
import { OpenAiCompatibleProvider } from "./openAiCompatibleProvider.js";
import type { LlmProvider, LlmRequest } from "./types.js";

export class LlmRouter {
  private readonly providers = new Map<string, LlmProvider>();

  constructor() {
    this.register(new OpenAiCompatibleProvider("ai_cc", config.providers.ai_cc.baseUrl, config.providers.ai_cc.apiKey, config.providers.ai_cc.model));
    this.register(
      new OpenAiCompatibleProvider(
        "local",
        config.providers.local.baseUrl,
        config.providers.local.apiKey,
        config.providers.local.model,
        config.providers.local.fallbackModel,
        config.providers.local.think
      )
    );
  }

  register(provider: LlmProvider) {
    this.providers.set(provider.name, provider);
  }

  get(providerName = config.defaultProvider) {
    const provider = this.providers.get(providerName);
    if (!provider) throw new Error(`Unknown LLM provider: ${providerName}`);
    return provider;
  }

  complete(request: LlmRequest) {
    return this.get(request.provider).complete(request);
  }

  stream(request: LlmRequest) {
    return this.get(request.provider).stream(request);
  }

  streamChat(request: LlmRequest) {
    return this.get(request.provider).streamChat(request.messages, request.tools, { model: request.model });
  }

  async list() {
    const providers = await Promise.all(
      [...this.providers.values()].map(async (provider) => ({
        name: provider.name,
        models: await provider.getModels()
      }))
    );
    return providers;
  }
}
