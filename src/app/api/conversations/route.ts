import { inArray } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { users } from "@/db/schema";
import { getCurrentUser, jsonError, unauthorized } from "@/lib/auth";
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

  if (hitLimit(`create-conversation:${me.id}`, 20, 10 * 60 * 1000)) {
    return jsonError("Çok fazla sohbet başlattınız. Biraz sonra tekrar deneyin.", 429);
  }

  const parsed = createConversationSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return jsonError(parsed.error.issues[0]?.message ?? "Bilgiler geçersiz.", 400);
  }
  const input = parsed.data;

  const requested = input.type === "direct" ? [input.userId] : [...new Set(input.memberIds)];
  const others = requested.filter((id) => id !== me.id);
  if (others.length === 0) return jsonError("Sohbet için başka bir kişi seçin.", 400);

  const found = await db.select({ id: users.id }).from(users).where(inArray(users.id, others));
  if (found.length !== others.length) return jsonError("Seçilen kişilerden biri bulunamadı.", 400);

  // Engel hangi yönde olursa olsun yeni sohbet açılmaz, gruba da eklenmez. Mevcut birebir sohbet
  // yine açılabilir (geçmiş görünsün), ama gönderim socket tarafında reddedilir.
  const blocked = await blockedAmong(me.id, others);

  let id: string;
  let notify: string[] = [];
  if (input.type === "group" && blocked.size > 0) {
    return jsonError("Seçilen kişilerden biri gruba eklenemiyor.", 403);
  }
  if (input.type === "direct") {
    const result = await createDirectConversation(me.id, others[0], blocked.size === 0);
    if (!result) return jsonError("Bu kişiyle sohbet başlatılamıyor.", 403);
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
