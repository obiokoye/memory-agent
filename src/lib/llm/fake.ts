import type { ChatMessage, LLM, LLMChunk, LLMRequest } from "./types";

/** What the fake model does on one call: say something, call tools, or both. */
export interface FakeTurn {
  text?: string;
  toolCalls?: { name: string; arguments: Record<string, unknown> }[];
}

export type Responder = (messages: ChatMessage[]) => FakeTurn;

/**
 * A fake LLM, like Http::fake() in Laravel. Tests use it with a fixed list of
 * turns; demo mode uses it with the scripted responder in demo-script.ts.
 * Text is streamed word by word so the UI behaves like the real thing.
 */
export class FakeLLM implements LLM {
  private callCount = 0;
  readonly requests: LLMRequest[] = [];

  constructor(
    private readonly respond: Responder,
    private readonly delayMs = 0,
  ) {}

  /** Replays turns in order, one per call. */
  static scripted(turns: FakeTurn[], delayMs = 0): FakeLLM {
    let i = 0;
    return new FakeLLM(() => turns[i++] ?? { text: "(no more scripted turns)" }, delayMs);
  }

  get calls(): number {
    return this.callCount;
  }

  async *stream(request: LLMRequest): AsyncIterable<LLMChunk> {
    this.callCount++;
    this.requests.push(structuredClone(request));
    const turn = this.respond(request.messages);

    if (turn.text) {
      for (const piece of turn.text.match(/\S+\s*|\s+/g) ?? []) {
        if (this.delayMs) await sleep(this.delayMs);
        yield { type: "text", delta: piece };
      }
    }
    for (const [i, call] of (turn.toolCalls ?? []).entries()) {
      yield {
        type: "tool_call",
        call: { id: `fake_${this.callCount}_${i}`, name: call.name, arguments: call.arguments },
      };
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
