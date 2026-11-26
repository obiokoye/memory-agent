/**
 * Provider configuration.
 *
 * Every provider below exposes an OpenAI-compatible Chat Completions API,
 * so one client library (the `openai` package) works for all of them.
 * Switch providers by changing LLM_PROVIDER in .env — no code changes.
 */

export type ProviderName = "gemini" | "groq" | "openai" | "anthropic";

export interface Provider {
  name: ProviderName;
  baseURL?: string;
  keyEnv: string;
  defaultModel: string;
  /** Embedding model if the provider offers an embeddings endpoint. */
  embeddingModel?: string;
}

export const PROVIDERS: Record<ProviderName, Provider> = {
  // Free tier: https://aistudio.google.com/apikey
  gemini: {
    name: "gemini",
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
    keyEnv: "GEMINI_API_KEY",
    defaultModel: "gemini-2.5-flash",
    embeddingModel: "gemini-embedding-001",
  },
  // Free tier: https://console.groq.com/keys (no embeddings API)
  groq: {
    name: "groq",
    baseURL: "https://api.groq.com/openai/v1",
    keyEnv: "GROQ_API_KEY",
    defaultModel: "llama-3.3-70b-versatile",
  },
  openai: {
    name: "openai",
    keyEnv: "OPENAI_API_KEY",
    defaultModel: "gpt-4o-mini",
    embeddingModel: "text-embedding-3-small",
  },
  // OpenAI SDK compatibility layer (no embeddings API)
  anthropic: {
    name: "anthropic",
    baseURL: "https://api.anthropic.com/v1/",
    keyEnv: "ANTHROPIC_API_KEY",
    defaultModel: "claude-haiku-4-5",
  },
};

export interface AppConfig {
  provider: Provider;
  model: string;
  apiKey: string | undefined;
  demoMode: boolean;
  /** Why demo mode is on, shown in the UI. */
  demoReason: string | null;
  embeddings: { kind: "api"; model: string } | { kind: "local" };
  memoryFile: string;
}

type Env = Record<string, string | undefined>;

export function loadConfig(env: Env = process.env): AppConfig {
  const name = (env.LLM_PROVIDER ?? "gemini").toLowerCase();
  if (!(name in PROVIDERS)) {
    throw new Error(
      `Unknown LLM_PROVIDER "${name}". Choose one of: ${Object.keys(PROVIDERS).join(", ")}`,
    );
  }
  const provider = PROVIDERS[name as ProviderName];
  const apiKey = env[provider.keyEnv]?.trim() || undefined;

  let demoReason: string | null = null;
  if (env.DEMO_MODE?.toLowerCase() === "true") demoReason = "DEMO_MODE=true";
  else if (!apiKey) demoReason = `no ${provider.keyEnv} set`;
  const demoMode = demoReason !== null;

  const wantLocal = (env.EMBEDDINGS ?? "auto").toLowerCase() === "local";
  const embeddingModel = env.EMBEDDING_MODEL || provider.embeddingModel;
  const embeddings: AppConfig["embeddings"] =
    demoMode || wantLocal || !embeddingModel
      ? { kind: "local" }
      : { kind: "api", model: embeddingModel };

  // Vercel's filesystem is read-only except /tmp.
  const memoryFile =
    env.MEMORY_FILE || (env.VERCEL ? "/tmp/memory-agent/memories.json" : ".data/memories.json");

  return {
    provider,
    model: env.LLM_MODEL || provider.defaultModel,
    apiKey,
    demoMode,
    demoReason,
    embeddings,
    memoryFile,
  };
}
