import { existsSync } from "node:fs";
import { resolve } from "node:path";
import dotenv from "dotenv";

const candidateEnvFiles = [
  resolve(process.cwd(), ".env"),
  resolve(process.cwd(), "../../.env"),
  resolve(process.cwd(), "../.env")
];

const envPath = candidateEnvFiles.find((file) => existsSync(file));
dotenv.config(envPath ? { path: envPath } : undefined);

export const config = {
  nodeEnv: process.env.NODE_ENV ?? "development",
  port: Number(process.env.API_PORT ?? 4000),
  databaseUrl: process.env.DATABASE_URL ?? "postgres://devops:devops@localhost:5432/devops_agent",
  redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
  defaultProvider: process.env.DEFAULT_LLM_PROVIDER ?? "ai_cc",
  agentWorkspace: process.env.AGENT_WORKSPACE ?? process.cwd(),
  providers: {
    ai_cc: {
      baseUrl: process.env.AI_CC_BASE_URL ?? "https://api.ai.cc/v1",
      apiKey: process.env.AI_CC_API_KEY ?? "",
      model: process.env.AI_CC_MODEL ?? "gpt-5.4-mini"
    },
    local: {
      baseUrl: process.env.LOCAL_OPENAI_BASE_URL ?? "http://localhost:11434/v1",
      apiKey: process.env.LOCAL_OPENAI_API_KEY ?? "ollama",
      model: process.env.LOCAL_OPENAI_MODEL ?? "llama3.1",
      fallbackModel: process.env.LOCAL_OPENAI_FALLBACK_MODEL ?? "",
      think: process.env.LOCAL_OPENAI_THINK === "true"
    }
  }
};
