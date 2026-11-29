import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser, jsonError, unauthorized } from "@/lib/auth";
import { t } from "@/lib/i18n";
import { auth } from "@/lib/better-auth";
import { hitLimit } from "@/lib/rate-limit";
import { pushSubscriptionSchema } from "@/lib/validation";
import { pushEnabled, removeSubscription, saveSubscription, vapidPublicKey } from "@/server/push";

export const dynamic = "force-dynamic";

/** Without VAPID keys on the server the client does not offer a push subscription. */
export async function GET() {
  const me = await getCurrentUser();
  if (!me) return unauthorized();
  return NextResponse.json({ enabled: pushEnabled, publicKey: vapidPublicKey });
}

export async function POST(request: Request) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return unauthorized();
  const me = session.user;
  if (!pushEnabled) return jsonError(t.errors.push.disabled, 404);
  if (await hitLimit(`push:${me.id}`, 20, 60_000)) return jsonError(t.errors.tooFast, 429);

  const parsed = pushSubscriptionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(t.errors.push.invalidSubscription, 400);
  const { endpoint, keys } = parsed.data;
  await saveSubscription(me.id, session.session.id, { endpoint, p256dh: keys.p256dh, auth: keys.auth });
  return NextResponse.json({ ok: true }, { status: 201 });
}

export async function DELETE(request: Request) {
  const me = await getCurrentUser();
  if (!me) return unauthorized();
  const parsed = z.object({ endpoint: z.string().max(2000) }).safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(t.errors.invalidRequest, 400);
  await removeSubscription(me.id, parsed.data.endpoint);
  return NextResponse.json({ ok: true });
}
