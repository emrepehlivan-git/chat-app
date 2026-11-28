import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser, jsonError, unauthorized } from "@/lib/auth";
import { hitLimit } from "@/lib/rate-limit";
import { applyBlockPresence } from "@/server/block-events";
import { unblockUser } from "@/server/chat-service";

export async function DELETE(_request: Request, context: { params: Promise<{ userId: string }> }) {
  const me = await getCurrentUser();
  if (!me) return unauthorized();
  if (hitLimit(`block:${me.id}`, 30, 60_000)) return jsonError("Çok hızlı işlem yapıyorsunuz.", 429);

  const userId = z.uuid().safeParse((await context.params).userId);
  if (!userId.success) return jsonError("İstek geçersiz.", 400);

  await unblockUser(me.id, userId.data);
  await applyBlockPresence(me.id, userId.data, false);
  return NextResponse.json({ ok: true });
}
