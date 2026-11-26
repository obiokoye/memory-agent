import { describe, expect, it } from "vitest";
import { loadConfig } from "@/lib/config";
import { handleChat } from "@/lib/http";
import { createRuntime } from "@/lib/runtime";
import { FakeLLM } from "@/lib/llm/fake";

describe("loadConfig", () => {
  it("defaults to Gemini and turns on demo mode without a key", () => {
    const c = loadConfig({});
    expect(c.provider.name).toBe("gemini");
    expect(c.model).toBe("gemini-2.5-flash");
    expect(c.demoMode).toBe(true);
    expect(c.demoReason).toBe("no GEMINI_API_KEY set");
    expect(c.embeddings).toEqual({ kind: "local" });
  });

  it("uses provider embeddings when a key is set", () => {
    const c = loadConfig({ GEMINI_API_KEY: "k" });
    expect(c.demoMode).toBe(false);
    expect(c.embeddings).toEqual({ kind: "api", model: "gemini-embedding-001" });
  });

  it("falls back to local embeddings for providers without an embeddings API", () => {
    const c = loadConfig({ LLM_PROVIDER: "groq", GROQ_API_KEY: "k" });
    expect(c.embeddings).toEqual({ kind: "local" });
  });

  it("honours DEMO_MODE=true even with a key, and /tmp on Vercel", () => {
    const c = loadConfig({ GEMINI_API_KEY: "k", DEMO_MODE: "true", VERCEL: "1" });
    expect(c.demoMode).toBe(true);
    expect(c.memoryFile.startsWith("/tmp/")).toBe(true);
  });

  it("rejects unknown providers", () => {
    expect(() => loadConfig({ LLM_PROVIDER: "nope" })).toThrow(/Unknown LLM_PROVIDER/);
  });
});

describe("POST /api/chat handler", () => {
  const runtime = () => {
    const rt = createRuntime({ ...loadConfig({}), memoryFile: "/dev/null/never-written" });
    rt.llm = FakeLLM.scripted([{ text: "Hello!" }]);
    return rt;
  };
  const post = (body: unknown) =>
    new Request("http://localhost/api/chat", { method: "POST", body: JSON.stringify(body) });

  it("streams newline-delimited JSON events", async () => {
    const rt = runtime();
    // Avoid touching disk: swap in an in-memory store.
    const { MemoryStore } = await import("@/lib/memory/store");
    rt.store = new MemoryStore(rt.embedder);

    const res = await handleChat(post({ userId: "user-12345", message: "hi" }), rt);
    expect(res.headers.get("content-type")).toContain("application/x-ndjson");
    const events = (await res.text()).trim().split("\n").map((l) => JSON.parse(l));
    expect(events.map((e) => e.type)).toEqual(["recall", "text", "done"]);
  });

  it("validates the request body", async () => {
    const res = await handleChat(post({ userId: "x", message: "" }), runtime());
    expect(res.status).toBe(400);
  });
});
