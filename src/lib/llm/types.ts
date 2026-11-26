/** The small, provider-neutral contract the agent talks to. */

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; content: string; toolCallId: string; name: string };

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the arguments. */
  parameters: Record<string, unknown>;
}

export type LLMChunk = { type: "text"; delta: string } | { type: "tool_call"; call: ToolCall };

export interface LLMRequest {
  messages: ChatMessage[];
  tools: ToolSpec[];
}

export interface LLM {
  /** Streams text deltas, then any tool calls the model wants to make. */
  stream(request: LLMRequest): AsyncIterable<LLMChunk>;
}
