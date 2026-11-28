import { eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { userReports, users } from "@/db/schema";
import { getCurrentUser, jsonError, unauthorized } from "@/lib/auth";
import { logger } from "@/lib/logger";
import { hitLimit } from "@/lib/rate-limit";
import { reportSchema } from "@/lib/validation";
import { applyBlockPresence } from "@/server/block-events";
import { blockUser, getMemberIds } from "@/server/chat-service";

/**
 * Kullanıcıyı şikâyet eder. Sunucu mesajları okuyamaz; kanıt yalnızca şikâyet edenin kendi cihazında
 * çözüp gönderdiği mesajlardır ve şikâyet edilenin gönderdikleriyle sınırlıdır.
 */
export async function POST(request: Request) {
  const me = await getCurrentUser();
  if (!me) return unauthorized();
  if (hitLimit(`report:${me.id}`, 10, 60 * 60 * 1000)) {
    return jsonError("Çok fazla şikâyet gönderdiniz. Biraz sonra tekrar deneyin.", 429);
  }

  const parsed = reportSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? "Bilgiler geçersiz.", 400);
  const { userId, conversationId, reason, note, evidence, block } = parsed.data;
  if (userId === me.id) return jsonError("Kendinizi şikâyet edemezsiniz.", 400);

  const [target] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1);
  if (!target) return jsonError("Kişi bulunamadı.", 404);

  if (conversationId) {
    const memberIds = await getMemberIds(conversationId);
    if (!memberIds.includes(me.id)) return jsonError("Sohbet bulunamadı.", 404);
  }
  // Başkasının mesajı kanıt olarak eklenemesin.
  const ownEvidence = evidence?.filter((item) => item.senderId === userId);

  const [report] = await db
    .insert(userReports)
    .values({
      reporterId: me.id,
      reportedId: userId,
      conversationId: conversationId ?? null,
      reason,
      note: note || null,
      evidence: ownEvidence?.length ? ownEvidence : null,
    })
    .returning({ id: userReports.id });

  logger.warn("Kullanıcı şikâyet edildi", { reportId: report.id, reason, reportedId: userId, reporterId: me.id });

  if (block) {
    await blockUser(me.id, userId);
    await applyBlockPresence(me.id, userId, true);
  }
  return NextResponse.json({ ok: true }, { status: 201 });
}
