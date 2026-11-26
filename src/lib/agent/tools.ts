import { z } from "zod";
import type { ToolSpec } from "../llm/types";
import { checkMemory, MAX_MEMORY_CHARS } from "../memory/guard";
import { MEMORY_KINDS, type MemoryStore } from "../memory/store";

/** JSON Schemas the model sees (its "API docs" for our tools). */
export const TOOL_SPECS: ToolSpec[] = [
  {
    name: "save_memory",
    description:
      "Save one durable fact about the user to long-term memory (name, role, location, " +
      "preferences, goals, important events). One short third-person sentence per call, " +
      'e.g. "Works as a Laravel developer". Never save secrets or chit-chat.',
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", description: `The memory, max ${MAX_MEMORY_CHARS} characters.` },
        kind: { type: "string", enum: [...MEMORY_KINDS] },
      },
      required: ["text", "kind"],
    },
  },
  {
    name: "search_memory",
    description:
      "Semantic search over the user's long-term memories. Use it when the answer may " +
      "depend on something the user told you in an earlier conversation.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to look for, in plain words." },
        limit: { type: "integer", minimum: 1, maximum: 10 },
      },
      required: ["query"],
    },
  },
  {
    name: "list_memories",
    description: "List everything remembered about the user, newest first.",
    parameters: { type: "object", properties: {} },
  },
  {
    name: "forget_memory",
    description:
      "Delete a memory by id. Use when the user asks you to forget something or when a " +
      "fact is out of date (then save the new fact).",
    parameters: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
];

// Model output is untrusted input: validate it like a Form Request would.
const schemas = {
  save_memory: z.object({ text: z.string(), kind: z.enum(MEMORY_KINDS).catch("fact") }),
  search_memory: z.object({
    query: z.string().min(1).max(500),
    limit: z.coerce.number().int().min(1).max(10).optional(),
  }),
  list_memories: z.object({}),
  forget_memory: z.object({ id: z.string().min(1).max(64) }),
};

export type ToolName = keyof typeof schemas;

export async function runTool(
  store: MemoryStore,
  userId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!(name in schemas)) return { error: `unknown tool "${name}"` };
  const parsed = schemas[name as ToolName].safeParse(args);
  if (!parsed.success) {
    return { error: `invalid arguments: ${parsed.error.issues.map((i) => i.message).join("; ")}` };
  }

  switch (name as ToolName) {
    case "save_memory": {
      const { text, kind } = parsed.data as z.infer<typeof schemas.save_memory>;
      const check = checkMemory(text);
      if (!check.ok) return { status: "rejected", reason: check.reason };
      return { ...(await store.add(userId, check.text, kind)) };
    }
    case "search_memory": {
      const { query, limit } = parsed.data as z.infer<typeof schemas.search_memory>;
      const results = await store.search(userId, query, { limit: limit ?? 5, minScore: 0.1 });
      return { results: results.map(({ id, text, kind, score }) => ({ id, text, kind, score })) };
    }
    case "list_memories": {
      const memories = await store.list(userId);
      return {
        count: memories.length,
        memories: memories.slice(0, 50).map(({ id, text, kind }) => ({ id, text, kind })),
      };
    }
    case "forget_memory": {
      const { id } = parsed.data as z.infer<typeof schemas.forget_memory>;
      return { status: (await store.remove(userId, id)) ? "forgotten" : "not_found", id };
    }
  }
}
