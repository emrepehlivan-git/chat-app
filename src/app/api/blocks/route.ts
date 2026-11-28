import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { users } from "@/db/schema";
import { getCurrentUser, jsonError, unauthorized } from "@/lib/auth";
import { hitLimit } from "@/lib/rate-limit";
import { applyBlockPresence } from "@/server/block-events";
import { blockUser, listBlockedUsers } from "@/server/chat-service";

export async function GET() {
  const me = await getCurrentUser();
  if (!me) return unauthorized();
  return NextResponse.json({ users: await listBlockedUsers(me.id) });
}

const bodySchema = z.object({ userId: z.uuid() });

export async function POST(request: Request) {
  const me = await getCurrentUser();
  if (!me) return unauthorized();
  if (hitLimit(`block:${me.id}`, 30, 60_000)) return jsonError("Çok hızlı işlem yapıyorsunuz.", 429);

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError("İstek geçersiz.", 400);
  const { userId } = parsed.data;
  if (userId === me.id) return jsonError("Kendinizi engelleyemezsiniz.", 400);

  const [target] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1);
  if (!target) return jsonError("Kişi bulunamadı.", 404);

  await blockUser(me.id, userId);
  await applyBlockPresence(me.id, userId, true);
  return NextResponse.json({ ok: true }, { status: 201 });
}
