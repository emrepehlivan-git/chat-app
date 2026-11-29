import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser, jsonError, unauthorized } from "@/lib/auth";
import { t } from "@/lib/i18n";
import { logger } from "@/lib/logger";
import { hitLimit } from "@/lib/rate-limit";
import { memberRoleSchema } from "@/lib/validation";
import { getMemberIds, removeGroupMember, setMemberRole } from "@/server/chat-service";
import { emitConversationUpdated, finishLeave } from "@/server/conversation-events";
import { requireGroup } from "@/server/group-guard";

type Context = { params: Promise<{ id: string; userId: string }> };

/** Removes a member. Removing yourself means leaving; only an admin may remove someone else. */
export async function DELETE(_request: Request, context: Context) {
  const me = await getCurrentUser();
  if (!me) return unauthorized();

  const params = await context.params;
  const target = z.uuid().safeParse(params.userId);
  if (!target.success) return jsonError(t.errors.invalidRequest, 400);
  const leaving = target.data === me.id;

  const guard = await requireGroup(params.id, me, { admin: !leaving });
  if ("error" in guard) return guard.error;
  if (await hitLimit(`group-edit:${me.id}`, 30, 60_000)) return jsonError(t.errors.tooFast, 429);

  const result = await removeGroupMember(guard.conversationId, target.data);
  if (!result) return jsonError(t.errors.group.notMember, 404);

  logger.info(leaving ? "Left group" : "Removed from group", {
    conversationId: guard.conversationId,
    userId: me.id,
    targetId: target.data,
    groupDeleted: result.deleted,
  });
  await finishLeave(guard.conversationId, target.data, result);
  return NextResponse.json({ ok: true });
}

/** Promotes to or demotes from admin. */
export async function PATCH(request: Request, context: Context) {
  const me = await getCurrentUser();
  if (!me) return unauthorized();

  const params = await context.params;
  const target = z.uuid().safeParse(params.userId);
  if (!target.success) return jsonError(t.errors.invalidRequest, 400);

  const guard = await requireGroup(params.id, me, { admin: true });
  if ("error" in guard) return guard.error;
  if (await hitLimit(`group-edit:${me.id}`, 30, 60_000)) return jsonError(t.errors.tooFast, 429);

  const parsed = memberRoleSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(t.errors.invalidRequest, 400);

  const result = await setMemberRole(guard.conversationId, target.data, parsed.data.role);
  if (result === "not_found") return jsonError(t.errors.group.notMember, 404);
  if (result === "last_admin") {
    return jsonError(t.errors.group.lastAdmin, 400);
  }
  emitConversationUpdated(guard.conversationId, await getMemberIds(guard.conversationId));
  return NextResponse.json({ ok: true });
}
