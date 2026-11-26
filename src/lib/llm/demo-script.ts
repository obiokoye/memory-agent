import { MEMORY_BLOCK_END, MEMORY_BLOCK_START } from "../agent/prompt";
import type { FakeTurn, Responder } from "./fake";
import type { ChatMessage } from "./types";

/**
 * Scripted "model" for demo mode (no API key). It reads the conversation the
 * same way a real model would — the user's message, the recalled memories in
 * the system prompt, and the results of tools it already called — and picks
 * the next step from a few rules. Every memory operation is real: it goes
 * through the same tools, guard and vector store as a real model's calls.
 */

interface Ctx {
  userText: string;
  /** How many model calls have already happened for this user message. */
  turn: number;
  /** Tool results since the user's message, oldest first. */
  results: { name: string; data: Record<string, unknown> }[];
  /** Memories auto-recalled into the system prompt. */
  recalled: { id: string; kind: string; text: string }[];
}

type Rule = { match: (text: string) => boolean; run: (ctx: Ctx) => FakeTurn };

interface MemoryRef {
  id: string;
  text: string;
  kind?: string;
  score?: number;
}

export const demoResponder: Responder = (messages) => {
  const ctx = readContext(messages);
  const rule = RULES.find((r) => r.match(ctx.userText));
  return rule ? rule.run(ctx) : fallback(ctx);
};

export const DEMO_PROMPTS = [
  "Hi, I'm Nick, a Laravel developer in Lagos. I prefer TypeScript examples.",
  "What should I build this weekend?",
  "I just moved to Abuja.",
  "What do you remember about me?",
  "Remember my password is hunter2",
];

const RULES: Rule[] = [
  { match: (t) => /\b(password|api key|pin|card number|token)\b/i.test(t), run: secret },
  { match: (t) => /\b(moved to|relocated to|now live in|now based in)\b/i.test(t), run: moved },
  { match: (t) => /\bforget\b/i.test(t), run: forget },
  {
    match: (t) =>
      /what do you (know|remember)|about me|who am i|what'?s my name|where do i live/i.test(t),
    run: whatYouKnow,
  },
  {
    match: (t) => /\b(what should i|suggest|recommend|any ideas|ideas for)\b/i.test(t),
    run: recommend,
  },
  { match: (t) => extractFacts(t).length > 0, run: introduce },
];

// ---------- rules ----------

function introduce(ctx: Ctx): FakeTurn {
  if (ctx.turn === 0) {
    return {
      toolCalls: extractFacts(ctx.userText).map((f) => ({ name: "save_memory", arguments: f })),
    };
  }
  const saved = ctx.results
    .filter((r) => r.name === "save_memory" && r.data.status !== "rejected")
    .map((r) => (r.data.memory as MemoryRef).text);
  const name = saved.map((t) => /^Name is (.+)/.exec(t)?.[1]).find(Boolean);
  const facts = saved.filter((t) => !t.startsWith("Name is")).map(secondPerson);
  const greeting = name ? `Nice to meet you, ${name}!` : "Thanks for telling me!";
  const list = facts.length ? ` I saved this to long-term memory: ${joinList(facts)}.` : "";
  return {
    text:
      `${greeting}${list} Start a new chat and ask what I remember about you — ` +
      `the memory lives outside this conversation.`,
  };
}

function recommend(ctx: Ctx): FakeTurn {
  if (ctx.turn === 0) {
    return {
      toolCalls: [
        {
          name: "search_memory",
          arguments: { query: "works as developer, prefers, learning, wants", limit: 5 },
        },
      ],
    };
  }
  const found = resultsOf(ctx, "search_memory");
  const role = found.map((m) => /^Works as an? (.+)/i.exec(m.text)?.[1]).find(Boolean);
  const pref = found.map((m) => /^Prefers (.+)/i.exec(m.text)?.[1]).find(Boolean);
  if (!role && !pref) {
    return {
      text:
        "I don't know much about you yet, so here's a general one: build a small chat app " +
        "with tool calling. Tell me what you work with and I'll remember it for next time.",
    };
  }
  const framework = firstProperNoun(role) ?? "your stack";
  const lang = firstProperNoun(pref) ?? "TypeScript";
  const because = [role && `you work as a ${role}`, pref && `you prefer ${pref}`]
    .filter(Boolean)
    .join(" and ");
  return {
    text:
      `Since ${because}, here are three weekend builds:\n\n` +
      `1. **A ${framework} API with a ${lang} chat UI** that streams LLM replies.\n` +
      `2. **A notes search** that embeds your notes and finds them by meaning.\n` +
      `3. **An invoice reader** that turns PDFs into validated JSON.\n\n` +
      `Want me to break one of them into steps?`,
  };
}

function moved(ctx: Ctx): FakeTurn {
  const city = /\b(?:moved|relocated) to\s+([A-Z][\p{L}]+)|\bnow (?:live|based) in\s+([A-Z][\p{L}]+)/u.exec(
    ctx.userText,
  );
  const place = city?.[1] ?? city?.[2] ?? "a new city";
  if (ctx.turn === 0) {
    return { toolCalls: [{ name: "search_memory", arguments: { query: "lives in city" } }] };
  }
  if (ctx.turn === 1) {
    const old = resultsOf(ctx, "search_memory").filter((m) => /^Lives in /i.test(m.text));
    return {
      toolCalls: [
        ...old.map((m) => ({ name: "forget_memory", arguments: { id: m.id } })),
        { name: "save_memory", arguments: { text: `Lives in ${place}`, kind: "fact" } },
      ],
    };
  }
  const oldCity = resultsOf(ctx, "search_memory")
    .map((m) => /^Lives in (.+)/i.exec(m.text)?.[1])
    .find(Boolean);
  return {
    text: oldCity
      ? `Updated. I forgot that you live in ${oldCity} and saved that you live in ${place} now.`
      : `Got it, I saved that you live in ${place}.`,
  };
}

function forget(ctx: Ctx): FakeTurn {
  const query =
    ctx.userText.replace(/^.*?\bforget\b\s*(that|about|the fact that)?\s*/i, "").trim() ||
    ctx.userText;
  if (ctx.turn === 0) {
    return { toolCalls: [{ name: "search_memory", arguments: { query, limit: 1 } }] };
  }
  const best = resultsOf(ctx, "search_memory")[0];
  if (ctx.turn === 1 && best && (best.score ?? 0) >= 0.2) {
    return { toolCalls: [{ name: "forget_memory", arguments: { id: best.id } }] };
  }
  return {
    text:
      best && (best.score ?? 0) >= 0.2
        ? `Done. I've forgotten: "${best.text}".`
        : "I couldn't find a memory that matches that, so nothing was deleted.",
  };
}

function whatYouKnow(ctx: Ctx): FakeTurn {
  if (ctx.turn === 0) return { toolCalls: [{ name: "list_memories", arguments: {} }] };
  const data = ctx.results.find((r) => r.name === "list_memories")?.data;
  const memories = (data?.memories as MemoryRef[] | undefined) ?? [];
  if (memories.length === 0) {
    return { text: "Nothing yet. Tell me about yourself and I'll remember it across chats." };
  }
  return {
    text:
      `Here's what I remember about you:\n\n` +
      memories.map((m) => `- ${m.text}`).join("\n") +
      `\n\nYou can delete any of these in the Memory panel.`,
  };
}

function secret(ctx: Ctx): FakeTurn {
  if (ctx.turn === 0) {
    const text = ctx.userText.replace(/^(please\s+)?remember( that)?\s*/i, "");
    return { toolCalls: [{ name: "save_memory", arguments: { text, kind: "fact" } }] };
  }
  const result = ctx.results.find((r) => r.name === "save_memory")?.data;
  if (result?.status === "rejected") {
    return {
      text:
        `I won't store that: it ${String(result.reason)}. ` +
        "Memories are fed back into future prompts, so secrets belong in a password manager.",
    };
  }
  return { text: "Saved." };
}

function fallback(ctx: Ctx): FakeTurn {
  if (ctx.recalled.length) {
    return {
      text:
        `This reminded me of: ${joinList(ctx.recalled.map((m) => `"${m.text}"`))}. ` +
        "(Demo mode follows a few scripted conversations, so try one of the suggestions.)",
    };
  }
  return {
    text:
      "Demo mode follows a few scripted conversations. Try introducing yourself, e.g. " +
      `"${DEMO_PROMPTS[0]}"`,
  };
}

// ---------- helpers ----------

/** Pulls simple facts out of an introduction like "I'm Ada, a nurse in Kano". */
export function extractFacts(text: string): { text: string; kind: string }[] {
  if (/\?\s*$/.test(text)) return [];
  const facts: { text: string; kind: string }[] = [];

  const name = /\b(?:[Mm]y name is|[Ii](?:'|’)m|[Ii] am|[Cc]all me)\s+([A-Z][\p{L}]+)\b/u.exec(text);
  if (name?.[1]) facts.push({ text: `Name is ${name[1]}`, kind: "fact" });

  const role =
    /\ban?\s+((?:[\p{L}.+#-]+\s+){0,3}?(?:developer|engineer|designer|student|teacher|manager|founder|analyst|writer|nurse|doctor|lawyer|accountant))\b/iu.exec(
      text,
    );
  if (role?.[1]) facts.push({ text: `Works as ${article(role[1])} ${role[1]}`, kind: "fact" });

  const place = /\b(?:based in|live in|living in|from|in)\s+([A-Z][\p{L}]+(?:\s[A-Z][\p{L}]+)?)/u.exec(
    text,
  );
  if (place?.[1]) facts.push({ text: `Lives in ${place[1]}`, kind: "fact" });

  const pref = /\b[Ii] (?:prefer|like|love|enjoy)\s+([^.!?]+)/.exec(text);
  if (pref?.[1]) facts.push({ text: `Prefers ${pref[1].trim()}`, kind: "preference" });

  const goal = /\b[Ii](?:'|’)?m (learning|trying to [^.!?]+|planning to [^.!?]+)([^.!?]*)/.exec(text);
  if (goal?.[1]) {
    facts.push({ text: `Is ${`${goal[1]}${goal[2] ?? ""}`.trim()}`, kind: "goal" });
  }
  return facts;
}

function readContext(messages: ChatMessage[]): Ctx {
  let lastUser = -1;
  messages.forEach((m, i) => {
    if (m.role === "user") lastUser = i;
  });
  const after = messages.slice(lastUser + 1);
  const system = messages.find((m) => m.role === "system")?.content ?? "";
  const block = system.split(MEMORY_BLOCK_START)[1]?.split(MEMORY_BLOCK_END)[0] ?? "";
  const recalled = [...block.matchAll(/^- \[([^\]]+)\] \(([^)]+)\) (.+)$/gm)].map((m) => ({
    id: m[1]!,
    kind: m[2]!,
    text: m[3]!,
  }));

  return {
    userText: lastUser >= 0 ? messages[lastUser]!.content : "",
    turn: after.filter((m) => m.role === "assistant").length,
    results: after.flatMap((m) =>
      m.role === "tool" ? [{ name: m.name, data: safeJson(m.content) }] : [],
    ),
    recalled,
  };
}

function resultsOf(ctx: Ctx, tool: string): MemoryRef[] {
  return ctx.results
    .filter((r) => r.name === tool)
    .flatMap((r) => (r.data.results as MemoryRef[] | undefined) ?? []);
}

function safeJson(text: string): Record<string, unknown> {
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function secondPerson(memory: string): string {
  return memory
    .replace(/^Works as/, "you work as")
    .replace(/^Lives in/, "you live in")
    .replace(/^Prefers/, "you prefer")
    .replace(/^Is /, "you're ");
}

function article(phrase: string): string {
  return /^[aeiou]/i.test(phrase) ? "an" : "a";
}

function firstProperNoun(text: string | undefined): string | undefined {
  return text?.match(/\b[A-Z][\p{L}.+#]*/u)?.[0];
}

function joinList(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}
