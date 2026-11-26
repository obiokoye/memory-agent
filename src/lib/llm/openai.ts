import OpenAI from "openai";
import type { ChatCompletionMessageParam } from "openai/resources/chat/completions";
import type { ChatMessage, LLM, LLMChunk, LLMRequest, ToolCall } from "./types";

/** Real client: any OpenAI-compatible Chat Completions endpoint, streamed. */
export class OpenAICompatibleLLM implements LLM {
  constructor(
    private readonly client: OpenAI,
    private readonly model: string,
  ) {}

  async *stream({ messages, tools }: LLMRequest): AsyncIterable<LLMChunk> {
    const stream = await this.client.chat.completions.create({
      model: this.model,
      messages: messages.map(toOpenAI),
      tools: tools.map((t) => ({
        type: "function" as const,
        function: { name: t.name, description: t.description, parameters: t.parameters },
      })),
      stream: true,
    });

    // Tool calls arrive in fragments (name first, JSON arguments in pieces),
    // keyed by index. Collect them and emit once the stream ends.
    const pending = new Map<number, { id: string; name: string; args: string }>();

    for await (const chunk of stream) {
      const delta = chunk.choices[0]?.delta;
      if (!delta) continue;
      if (delta.content) yield { type: "text", delta: delta.content };
      for (const [i, tc] of (delta.tool_calls ?? []).entries()) {
        const index = tc.index ?? i;
        const entry = pending.get(index) ?? { id: "", name: "", args: "" };
        if (tc.id) entry.id = tc.id;
        if (tc.function?.name) entry.name = tc.function.name;
        if (tc.function?.arguments) entry.args += tc.function.arguments;
        pending.set(index, entry);
      }
    }

    for (const [index, entry] of [...pending.entries()].sort((a, b) => a[0] - b[0])) {
      const call: ToolCall = {
        id: entry.id || `call_${index}`,
        name: entry.name,
        arguments: parseArgs(entry.args),
      };
      yield { type: "tool_call", call };
    }
  }
}

function parseArgs(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return { _invalid_json: raw };
  }
}

function toOpenAI(message: ChatMessage): ChatCompletionMessageParam {
  switch (message.role) {
    case "system":
    case "user":
      return { role: message.role, content: message.content };
    case "assistant":
      return {
        role: "assistant",
        content: message.content || null,
        ...(message.toolCalls?.length
          ? {
              tool_calls: message.toolCalls.map((c) => ({
                id: c.id,
                type: "function" as const,
                function: { name: c.name, arguments: JSON.stringify(c.arguments) },
              })),
            }
          : {}),
      };
    case "tool":
      return { role: "tool", content: message.content, tool_call_id: message.toolCallId };
  }
}
