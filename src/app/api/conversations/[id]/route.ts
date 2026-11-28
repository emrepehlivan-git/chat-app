import { NextResponse } from "next/server";
import { getCurrentUser, jsonError, unauthorized } from "@/lib/auth";
import { logger } from "@/lib/logger";
import { hitLimit } from "@/lib/rate-limit";
import { renameGroupSchema } from "@/lib/validation";
import { getMemberIds, renameGroup } from "@/server/chat-service";
import { emitConversationUpdated } from "@/server/conversation-events";
import { requireGroup } from "@/server/group-guard";

/** Grubu yeniden adlandırır. Yalnızca yöneticiler. */
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const me = await getCurrentUser();
  if (!me) return unauthorized();

  const guard = await requireGroup((await context.params).id, me, { admin: true });
  if ("error" in guard) return guard.error;
  if (hitLimit(`group-edit:${me.id}`, 30, 60_000)) return jsonError("Çok hızlı işlem yapıyorsunuz.", 429);

  const parsed = renameGroupSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? "Grup adı geçersiz.", 400);

  await renameGroup(guard.conversationId, parsed.data.name);
  logger.info("Grup yeniden adlandırıldı", { conversationId: guard.conversationId, userId: me.id });
  emitConversationUpdated(guard.conversationId, await getMemberIds(guard.conversationId));
  return NextResponse.json({ ok: true });
}
