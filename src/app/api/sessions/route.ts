import { and, desc, eq, gt, ne } from "drizzle-orm";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { sessions } from "@/db/schema";
import { jsonError, unauthorized } from "@/lib/auth";
import { auth } from "@/lib/better-auth";
import { logger } from "@/lib/logger";
import { hitLimit } from "@/lib/rate-limit";
import type { SessionInfo } from "@/lib/types";
import { getIO, sessionRoom } from "@/server/io";

/** Açık oturumlar. Better Auth'un /list-sessions ucunun aksine oturum belirteçleri tarayıcıya verilmez. */
export async function GET() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return unauthorized();

  const rows = await db
    .select({
      id: sessions.id,
      userAgent: sessions.userAgent,
      ipAddress: sessions.ipAddress,
      createdAt: sessions.createdAt,
      updatedAt: sessions.updatedAt,
    })
    .from(sessions)
    .where(and(eq(sessions.userId, session.user.id), gt(sessions.expiresAt, new Date())))
    .orderBy(desc(sessions.updatedAt));

  const list: SessionInfo[] = rows.map((row) => ({
    id: row.id,
    userAgent: row.userAgent,
    ipAddress: row.ipAddress,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    current: row.id === session.session.id,
  }));
  return NextResponse.json({ sessions: list });
}

/** Bu oturum dışındaki tüm oturumları kapatır. */
export async function DELETE() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return unauthorized();
  if (hitLimit(`sessions:${session.user.id}`, 20, 60_000)) return jsonError("Çok hızlı işlem yapıyorsunuz.", 429);

  const revoked = await db
    .delete(sessions)
    .where(and(eq(sessions.userId, session.user.id), ne(sessions.id, session.session.id)))
    .returning({ id: sessions.id });
  const io = getIO();
  for (const { id } of revoked) io?.in(sessionRoom(id)).disconnectSockets(true);
  logger.info("Diğer oturumlar kapatıldı", { userId: session.user.id, count: revoked.length });
  return NextResponse.json({ revoked: revoked.length });
}
