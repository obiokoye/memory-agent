import { jsonError, userIdSchema } from "@/lib/http";
import { getRuntime } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/memories?userId=... → everything remembered about this user. */
export async function GET(request: Request) {
  const userId = userIdSchema.safeParse(new URL(request.url).searchParams.get("userId"));
  if (!userId.success) return jsonError("Invalid userId");
  const memories = await getRuntime().store.list(userId.data);
  return Response.json({ memories });
}

/** DELETE /api/memories?userId=... → wipe this user's memory. */
export async function DELETE(request: Request) {
  const userId = userIdSchema.safeParse(new URL(request.url).searchParams.get("userId"));
  if (!userId.success) return jsonError("Invalid userId");
  const deleted = await getRuntime().store.clear(userId.data);
  return Response.json({ deleted });
}
