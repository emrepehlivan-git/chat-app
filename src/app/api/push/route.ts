import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser, jsonError, unauthorized } from "@/lib/auth";
import { auth } from "@/lib/better-auth";
import { hitLimit } from "@/lib/rate-limit";
import { pushSubscriptionSchema } from "@/lib/validation";
import { pushEnabled, removeSubscription, saveSubscription, vapidPublicKey } from "@/server/push";

export const dynamic = "force-dynamic";

/** Sunucuda VAPID anahtarları tanımlı değilse istemci push aboneliği önermez. */
export async function GET() {
  const me = await getCurrentUser();
  if (!me) return unauthorized();
  return NextResponse.json({ enabled: pushEnabled, publicKey: vapidPublicKey });
}

export async function POST(request: Request) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return unauthorized();
  const me = session.user;
  if (!pushEnabled) return jsonError("Bu sunucuda anlık bildirimler kapalı.", 404);
  if (hitLimit(`push:${me.id}`, 20, 60_000)) return jsonError("Çok hızlı işlem yapıyorsunuz.", 429);

  const parsed = pushSubscriptionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError("Abonelik geçersiz.", 400);
  const { endpoint, keys } = parsed.data;
  await saveSubscription(me.id, session.session.id, { endpoint, p256dh: keys.p256dh, auth: keys.auth });
  return NextResponse.json({ ok: true }, { status: 201 });
}

export async function DELETE(request: Request) {
  const me = await getCurrentUser();
  if (!me) return unauthorized();
  const parsed = z.object({ endpoint: z.string().max(2000) }).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError("İstek geçersiz.", 400);
  await removeSubscription(me.id, parsed.data.endpoint);
  return NextResponse.json({ ok: true });
}
