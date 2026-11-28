import { inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { users } from "@/db/schema";
import { getCurrentUser, jsonError, unauthorized } from "@/lib/auth";
import { logger } from "@/lib/logger";
import { hitLimit } from "@/lib/rate-limit";
import { addMembersSchema, GROUP_MEMBER_MAX } from "@/lib/validation";
import { addGroupMembers, blockedAmong, getMemberIds, GroupFullError } from "@/server/chat-service";
import { emitConversationNew, emitConversationUpdated } from "@/server/conversation-events";
import { requireGroup } from "@/server/group-guard";

/** Gruba üye ekler. Yalnızca yöneticiler; eklenenler eski mesajları görmez. */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const me = await getCurrentUser();
  if (!me) return unauthorized();

  const guard = await requireGroup((await context.params).id, me, { admin: true });
  if ("error" in guard) return guard.error;
  if (hitLimit(`group-add:${me.id}`, 20, 10 * 60 * 1000)) {
    return jsonError("Çok fazla kişi eklediniz. Biraz sonra tekrar deneyin.", 429);
  }

  const parsed = addMembersSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? "Bilgiler geçersiz.", 400);
  const requested = [...new Set(parsed.data.userIds)].filter((id) => id !== me.id);
  if (requested.length === 0) return jsonError("En az bir kişi seçin.", 400);

  const found = await db.select({ id: users.id }).from(users).where(inArray(users.id, requested));
  if (found.length !== requested.length) return jsonError("Seçilen kişilerden biri bulunamadı.", 400);
  if ((await blockedAmong(me.id, requested)).size > 0) {
    return jsonError("Seçilen kişilerden biri gruba eklenemiyor.", 403);
  }

  let added: string[];
  try {
    added = await addGroupMembers(guard.conversationId, requested);
  } catch (error) {
    if (error instanceof GroupFullError) return jsonError(`Bir grupta en fazla ${GROUP_MEMBER_MAX} kişi olabilir.`, 400);
    throw error;
  }

  if (added.length > 0) {
    logger.info("Gruba üye eklendi", { conversationId: guard.conversationId, userId: me.id, count: added.length });
    const memberIds = await getMemberIds(guard.conversationId);
    emitConversationNew(guard.conversationId, added);
    emitConversationUpdated(
      guard.conversationId,
      memberIds.filter((id) => !added.includes(id)),
    );
  }
  return NextResponse.json({ added });
}
