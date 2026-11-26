import { jsonError, userIdSchema } from "@/lib/http";
import { getRuntime } from "@/lib/runtime";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** DELETE /api/memories/{id}?userId=... → forget one memory. */
export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const userId = userIdSchema.safeParse(new URL(request.url).searchParams.get("userId"));
  if (!userId.success) return jsonError("Invalid userId");
  const removed = await getRuntime().store.remove(userId.data, id);
  return removed ? Response.json({ removed: id }) : jsonError("Not found", 404);
}
