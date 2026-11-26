import type { ChatMessage, LLM, ToolCall } from "../llm/types";
import type { MemoryStore, ScoredMemory } from "../memory/store";
import { buildSystemPrompt } from "./prompt";
import { runTool, TOOL_SPECS } from "./tools";

/** Events streamed to the browser, one JSON object per line. */
export type AgentEvent =
  | { type: "recall"; memories: ScoredMemory[] }
  | { type: "tool_call"; id: string; name: string; args: Record<string, unknown> }
  | { type: "tool_result"; id: string; name: string; result: Record<string, unknown> }
  | { type: "text"; delta: string }
  | { type: "done"; steps: number }
  | { type: "error"; message: string };

export interface HistoryMessage {
  role: "user" | "assistant";
  content: string;
}

export interface RunOptions {
  llm: LLM;
  store: MemoryStore;
  userId: string;
  message: string;
  /** Earlier turns of the *current* chat (short-term memory). */
  history?: HistoryMessage[];
  maxSteps?: number;
  recallLimit?: number;
  now?: Date;
}

/**
 * The agent loop with two kinds of memory:
 *  - short-term: the current chat history, sent with every request;
 *  - long-term: the vector store, which survives across chats.
 *
 * 1. Recall: embed the new message and fetch the most similar memories.
 * 2. Put them in the system prompt.
 * 3. Call the model. If it asks for tools (save/search/forget), run them,
 *    append the results and call it again. Stop when it answers in text.
 */
export async function* runAgent({
  llm,
  store,
  userId,
  message,
  history = [],
  maxSteps = 5,
  recallLimit = 4,
  now = new Date(),
}: RunOptions): AsyncGenerator<AgentEvent> {
  const recalled = await store.search(userId, message, { limit: recallLimit, minScore: 0.2 });
  yield { type: "recall", memories: recalled };

  const messages: ChatMessage[] = [
    { role: "system", content: buildSystemPrompt(recalled, now) },
    ...history,
    { role: "user", content: message },
  ];

  for (let step = 1; step <= maxSteps; step++) {
    let text = "";
    const toolCalls: ToolCall[] = [];

    for await (const chunk of llm.stream({ messages, tools: TOOL_SPECS })) {
      if (chunk.type === "text") {
        text += chunk.delta;
        yield { type: "text", delta: chunk.delta };
      } else {
        toolCalls.push(chunk.call);
      }
    }

    if (toolCalls.length === 0) {
      yield { type: "done", steps: step };
      return;
    }

    messages.push({ role: "assistant", content: text, toolCalls });
    for (const call of toolCalls) {
      yield { type: "tool_call", id: call.id, name: call.name, args: call.arguments };
      const result = await runTool(store, userId, call.name, call.arguments);
      yield { type: "tool_result", id: call.id, name: call.name, result };
      messages.push({
        role: "tool",
        toolCallId: call.id,
        name: call.name,
        content: JSON.stringify(result),
      });
    }
  }

  yield { type: "text", delta: `\n\n(Stopped after ${maxSteps} steps.)` };
  yield { type: "done", steps: maxSteps };
}
