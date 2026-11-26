import OpenAI from "openai";
import { loadConfig, type AppConfig } from "./config";
import { demoResponder } from "./llm/demo-script";
import { FakeLLM } from "./llm/fake";
import { OpenAICompatibleLLM } from "./llm/openai";
import type { LLM } from "./llm/types";
import { ApiEmbedder, HashEmbedder, type Embedder } from "./memory/embedder";
import { JsonFilePersistence, MemoryStore } from "./memory/store";

export interface Runtime {
  config: AppConfig;
  llm: LLM;
  embedder: Embedder;
  store: MemoryStore;
}

/**
 * Builds the app's services once per server process (like Laravel's service
 * container binding singletons in a ServiceProvider).
 */
export function createRuntime(config: AppConfig = loadConfig()): Runtime {
  const client =
    config.apiKey && !config.demoMode
      ? new OpenAI({ apiKey: config.apiKey, baseURL: config.provider.baseURL })
      : null;

  const llm: LLM = client
    ? new OpenAICompatibleLLM(client, config.model)
    : new FakeLLM(demoResponder, 25);

  const embedder: Embedder =
    client && config.embeddings.kind === "api"
      ? new ApiEmbedder(client, config.embeddings.model)
      : new HashEmbedder();

  const store = new MemoryStore(embedder, new JsonFilePersistence(config.memoryFile));
  return { config, llm, embedder, store };
}

const globalForRuntime = globalThis as unknown as { __memoryAgentRuntime?: Runtime };

export function getRuntime(): Runtime {
  globalForRuntime.__memoryAgentRuntime ??= createRuntime();
  return globalForRuntime.__memoryAgentRuntime;
}
