import { inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { users } from "@/db/schema";
import { getCurrentUser, jsonError, unauthorized } from "@/lib/auth";
import { t } from "@/lib/i18n";
import { hitLimit } from "@/lib/rate-limit";
import { createConversationSchema } from "@/lib/validation";
import {
  blockedAmong,
  createDirectConversation,
  createGroupConversation,
  listConversations,
  unhideConversation,
} from "@/server/chat-service";
import { getIO, userRoom } from "@/server/io";

export async function GET() {
  const me = await getCurrentUser();
  if (!me) return unauthorized();
  return NextResponse.json({ conversations: await listConversations(me.id) });
}

export async function POST(request: Request) {
  const me = await getCurrentUser();
  if (!me) return unauthorized();

  if (await hitLimit(`create-conversation:${me.id}`, 20, 10 * 60 * 1000)) {
    return jsonError(t.errors.conversation.tooManyCreated, 429);
  }

  const parsed = createConversationSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return jsonError(parsed.error.issues[0]?.message ?? t.errors.invalidInput, 400);
  }
  const input = parsed.data;

  const requested = input.type === "direct" ? [input.userId] : [...new Set(input.memberIds)];
  const others = requested.filter((id) => id !== me.id);
  if (others.length === 0) return jsonError(t.errors.conversation.pickSomeoneElse, 400);

  const found = await db.select({ id: users.id }).from(users).where(inArray(users.id, others));
  if (found.length !== others.length) return jsonError(t.errors.conversation.someoneNotFound, 400);

  // With a block in either direction no new conversation is created and nobody is added to a group. An
  // existing direct conversation can still be opened (so its history shows), but sending is rejected by the socket.
  const blocked = await blockedAmong(me.id, others);

  let id: string;
  let notify: string[] = [];
  if (input.type === "group" && blocked.size > 0) {
    return jsonError(t.errors.group.cannotAdd, 403);
  }
  if (input.type === "direct") {
    const result = await createDirectConversation(me.id, others[0], blocked.size === 0);
    if (!result) return jsonError(t.errors.conversation.cannotStart, 403);
    id = result.id;
    if (result.created) {
      notify = [me.id, others[0]];
    } else {
      await unhideConversation(id, me.id);
      notify = [me.id];
    }
  } else {
    const result = await createGroupConversation(me.id, input.name, others);
    id = result.id;
    notify = result.memberIds;
  }

  if (notify.length > 0) {
    getIO()?.to(notify.map(userRoom)).emit("conversation:new", { conversationId: id });
  }
  return NextResponse.json({ id }, { status: 201 });
}
