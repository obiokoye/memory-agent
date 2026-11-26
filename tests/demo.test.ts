import { describe, expect, it } from "vitest";
import { runAgent, type AgentEvent } from "@/lib/agent/agent";
import { DEMO_PROMPTS, demoResponder, extractFacts } from "@/lib/llm/demo-script";
import { FakeLLM } from "@/lib/llm/fake";
import { HashEmbedder } from "@/lib/memory/embedder";
import { MemoryStore } from "@/lib/memory/store";

async function chat(store: MemoryStore, message: string) {
  const events: AgentEvent[] = [];
  for await (const e of runAgent({ llm: new FakeLLM(demoResponder), store, userId: "demo-user", message })) {
    events.push(e);
  }
  return {
    events,
    text: events.flatMap((e) => (e.type === "text" ? [e.delta] : [])).join(""),
    tools: events.flatMap((e) => (e.type === "tool_call" ? [e.name] : [])),
  };
}

describe("extractFacts", () => {
  it("pulls name, role, city and preference from an introduction", () => {
    expect(extractFacts(DEMO_PROMPTS[0]!)).toEqual([
      { text: "Name is Nick", kind: "fact" },
      { text: "Works as a Laravel developer", kind: "fact" },
      { text: "Lives in Lagos", kind: "fact" },
      { text: "Prefers TypeScript examples", kind: "preference" },
    ]);
  });

  it("ignores questions", () => {
    expect(extractFacts("Am I a developer in Lagos?")).toEqual([]);
  });
});

describe("demo conversation (scripted model, real memory)", () => {
  it("remembers across chats, updates facts and refuses secrets", async () => {
    const store = new MemoryStore(new HashEmbedder());

    const intro = await chat(store, DEMO_PROMPTS[0]!);
    expect(intro.tools).toEqual(Array(4).fill("save_memory"));
    expect(intro.text).toContain("Nice to meet you, Nick!");
    expect(await store.list("demo-user")).toHaveLength(4);

    // A brand new chat (no history): recommendations use stored memories.
    const ideas = await chat(store, DEMO_PROMPTS[1]!);
    expect(ideas.tools).toEqual(["search_memory"]);
    expect(ideas.text).toContain("you work as a Laravel developer");
    expect(ideas.text).toContain("A Laravel API with a TypeScript chat UI");

    const moved = await chat(store, DEMO_PROMPTS[2]!);
    expect(moved.tools).toEqual(["search_memory", "forget_memory", "save_memory"]);
    expect(moved.text).toContain("live in Abuja now");
    const texts = (await store.list("demo-user")).map((m) => m.text);
    expect(texts).toContain("Lives in Abuja");
    expect(texts).not.toContain("Lives in Lagos");

    const recap = await chat(store, DEMO_PROMPTS[3]!);
    expect(recap.tools).toEqual(["list_memories"]);
    expect(recap.text).toContain("- Lives in Abuja");

    const secret = await chat(store, DEMO_PROMPTS[4]!);
    expect(secret.text).toContain("I won't store that");
    expect(await store.list("demo-user")).toHaveLength(4);

    const forgot = await chat(store, "Please forget that I prefer TypeScript examples");
    expect(forgot.tools).toEqual(["search_memory", "forget_memory"]);
    expect((await store.list("demo-user")).map((m) => m.text)).not.toContain(
      "Prefers TypeScript examples",
    );
  });

  it("falls back to a hint for unscripted messages", async () => {
    const { text } = await chat(new MemoryStore(new HashEmbedder()), "hello there");
    expect(text).toContain("Demo mode follows a few scripted conversations");
  });
});
