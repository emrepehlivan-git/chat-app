import { and, eq } from "drizzle-orm";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { sessions } from "@/db/schema";
import { jsonError, unauthorized } from "@/lib/auth";
import { auth } from "@/lib/better-auth";
import { logger } from "@/lib/logger";
import { hitLimit } from "@/lib/rate-limit";
import { getIO, sessionRoom } from "@/server/io";

/** Tek bir oturumu kapatır; o cihazın açık bağlantıları hemen kesilir. */
export async function DELETE(_request: Request, context: { params: Promise<{ id: string }> }) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return unauthorized();
  if (hitLimit(`sessions:${session.user.id}`, 20, 60_000)) return jsonError("Çok hızlı işlem yapıyorsunuz.", 429);

  const id = z.uuid().safeParse((await context.params).id);
  if (!id.success) return jsonError("İstek geçersiz.", 400);
  if (id.data === session.session.id) return jsonError("Bu oturumu kapatmak için çıkış yapın.", 400);

  const revoked = await db
    .delete(sessions)
    .where(and(eq(sessions.id, id.data), eq(sessions.userId, session.user.id)))
    .returning({ id: sessions.id });
  if (revoked.length === 0) return jsonError("Oturum bulunamadı.", 404);

  getIO()?.in(sessionRoom(id.data)).disconnectSockets(true);
  logger.info("Oturum kapatıldı", { userId: session.user.id, sessionId: id.data });
  return NextResponse.json({ ok: true });
}
