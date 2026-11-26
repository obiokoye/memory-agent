import { describe, expect, it } from "vitest";
import { runAgent, type AgentEvent } from "@/lib/agent/agent";
import { runTool } from "@/lib/agent/tools";
import { FakeLLM } from "@/lib/llm/fake";
import { HashEmbedder } from "@/lib/memory/embedder";
import { MemoryStore } from "@/lib/memory/store";

async function collect(gen: AsyncGenerator<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = [];
  for await (const e of gen) events.push(e);
  return events;
}

const text = (events: AgentEvent[]) =>
  events.flatMap((e) => (e.type === "text" ? [e.delta] : [])).join("");

describe("runAgent", () => {
  it("runs tool calls, feeds results back and streams the answer", async () => {
    const store = new MemoryStore(new HashEmbedder());
    const llm = FakeLLM.scripted([
      { toolCalls: [{ name: "save_memory", arguments: { text: "Lives in Lagos", kind: "fact" } }] },
      { text: "Saved that you live in Lagos." },
    ]);

    const events = await collect(runAgent({ llm, store, userId: "ada", message: "I live in Lagos" }));

    expect(events.map((e) => e.type)).toEqual([
      "recall",
      "tool_call",
      "tool_result",
      ...Array(6).fill("text"),
      "done",
    ]);
    expect(text(events)).toBe("Saved that you live in Lagos.");
    expect((await store.list("ada"))[0]?.text).toBe("Lives in Lagos");

    // The second model call saw the tool result.
    const second = llm.requests[1]!.messages;
    expect(second.at(-1)).toMatchObject({ role: "tool", name: "save_memory" });
  });

  it("recalls relevant memories into the system prompt of a new chat", async () => {
    const store = new MemoryStore(new HashEmbedder());
    await store.add("ada", "Prefers TypeScript examples", "preference");
    await store.add("ada", "Has a cat called Mango", "fact");
    const llm = FakeLLM.scripted([{ text: "Here's a TypeScript example." }]);

    const events = await collect(
      runAgent({ llm, store, userId: "ada", message: "Show me examples in TypeScript" }),
    );

    const recall = events[0];
    expect(recall?.type === "recall" && recall.memories.map((m) => m.text)).toEqual([
      "Prefers TypeScript examples",
    ]);
    const system = llm.requests[0]!.messages[0]!;
    expect(system.role).toBe("system");
    expect(system.content).toContain("Prefers TypeScript examples");
    expect(system.content).not.toContain("Mango");
  });

  it("includes short-term history before the new message", async () => {
    const store = new MemoryStore(new HashEmbedder());
    const llm = FakeLLM.scripted([{ text: "ok" }]);
    await collect(
      runAgent({
        llm,
        store,
        userId: "ada",
        message: "and now?",
        history: [
          { role: "user", content: "hi" },
          { role: "assistant", content: "hello" },
        ],
      }),
    );
    expect(llm.requests[0]!.messages.map((m) => m.role)).toEqual([
      "system",
      "user",
      "assistant",
      "user",
    ]);
  });

  it("stops after maxSteps if the model keeps calling tools", async () => {
    const store = new MemoryStore(new HashEmbedder());
    const loop = { toolCalls: [{ name: "list_memories", arguments: {} }] };
    const llm = new FakeLLM(() => loop);
    const events = await collect(runAgent({ llm, store, userId: "ada", message: "hi", maxSteps: 3 }));
    expect(llm.calls).toBe(3);
    expect(text(events)).toContain("Stopped after 3 steps");
  });
});

describe("runTool", () => {
  const store = new MemoryStore(new HashEmbedder());

  it("refuses to save secrets", async () => {
    const res = await runTool(store, "ada", "save_memory", { text: "my password is hunter2", kind: "fact" });
    expect(res.status).toBe("rejected");
    expect(await store.list("ada")).toHaveLength(0);
  });

  it("validates arguments and unknown tools", async () => {
    expect(await runTool(store, "ada", "search_memory", {})).toHaveProperty("error");
    expect(await runTool(store, "ada", "drop_database", {})).toEqual({
      error: 'unknown tool "drop_database"',
    });
  });

  it("can't forget another user's memory", async () => {
    const saved = await store.add("bob", "Lives in Kano", "fact");
    if (saved.status === "rejected") throw new Error("unexpected");
    const res = await runTool(store, "ada", "forget_memory", { id: saved.memory.id });
    expect(res.status).toBe("not_found");
    expect(await store.list("bob")).toHaveLength(1);
  });
});
