import { NextResponse } from "next/server";
import { getCurrentUser, jsonError, unauthorized } from "@/lib/auth";
import { t } from "@/lib/i18n";
import { verifyAccountPassword } from "@/lib/better-auth";
import { isValidBundle } from "@/lib/e2e/crypto";
import { hitLimit } from "@/lib/rate-limit";
import { publishKeySchema } from "@/lib/validation";
import { getContactIds } from "@/server/chat-service";
import { getIO, userRoom } from "@/server/io";
import { getOwnKey, publishKey } from "@/server/key-service";

export async function GET() {
  const me = await getCurrentUser();
  if (!me) return unauthorized();
  return NextResponse.json({ userId: me.id, key: await getOwnKey(me.id) });
}

export async function POST(request: Request) {
  const me = await getCurrentUser();
  if (!me) return unauthorized();

  const parsed = publishKeySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(t.errors.keys.invalid, 400);
  if (await hitLimit(`publish-key:${me.id}`, 10, 60 * 60 * 1000)) {
    return jsonError(t.errors.tooManyAttemptsLater, 429);
  }

  const { keyId, encryptionKey, signingKey, backup, password, expectedCurrentKeyId } = parsed.data;
  if (!(await verifyAccountPassword(me.id, password))) return jsonError(t.errors.wrongPassword, 403);
  if (!(await isValidBundle({ userId: me.id, keyId, encryptionKey, signingKey }))) {
    return jsonError(t.errors.keys.invalid, 400);
  }

  if (!(await publishKey({ userId: me.id, keyId, encryptionKey, signingKey, backup, expectedCurrentKeyId }))) {
    return jsonError(t.errors.keys.changedElsewhere, 409);
  }

  const contactIds = await getContactIds(me.id);
  getIO()
    ?.to([me.id, ...contactIds].map(userRoom))
    .emit("keys:updated", { userId: me.id, keyId });
  return NextResponse.json({ ok: true }, { status: 201 });
}
