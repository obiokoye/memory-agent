import { z } from "zod";
import { runAgent, type AgentEvent } from "./agent/agent";
import type { Runtime } from "./runtime";

/** Request validation, the Form Request of this app. */
export const userIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{8,64}$/, "userId must be 8-64 letters, digits, _ or -");

export const chatRequestSchema = z.object({
  userId: userIdSchema,
  message: z.string().trim().min(1).max(2000),
  history: z
    .array(
      z.object({ role: z.enum(["user", "assistant"]), content: z.string().max(4000) }),
    )
    .max(20)
    .default([]),
});

export function jsonError(message: string, status = 400): Response {
  return Response.json({ error: message }, { status });
}

/** Runs the agent and streams its events as newline-delimited JSON. */
export async function handleChat(request: Request, runtime: Runtime): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonError("Body must be JSON");
  }
  const parsed = chatRequestSchema.safeParse(body);
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? "Invalid request");

  const { userId, message, history } = parsed.data;
  const encoder = new TextEncoder();
  const send = (controller: ReadableStreamDefaultController, event: AgentEvent) =>
    controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));

  const stream = new ReadableStream({
    async start(controller) {
      try {
        for await (const event of runAgent({
          llm: runtime.llm,
          store: runtime.store,
          userId,
          message,
          history,
        })) {
          send(controller, event);
        }
      } catch (err) {
        console.error(err);
        send(controller, {
          type: "error",
          message: "The model call failed. Check your API key and provider settings.",
        });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
