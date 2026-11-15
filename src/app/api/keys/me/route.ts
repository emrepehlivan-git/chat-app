import { NextResponse } from "next/server";
import { getCurrentUser, jsonError, unauthorized } from "@/lib/auth";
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
  if (!parsed.success) return jsonError("Anahtar geçersiz.", 400);
  if (hitLimit(`publish-key:${me.id}`, 10, 60 * 60 * 1000)) {
    return jsonError("Çok fazla deneme yapıldı. Biraz sonra tekrar deneyin.", 429);
  }

  const { keyId, encryptionKey, signingKey, backup, password, expectedCurrentKeyId } = parsed.data;
  if (!(await verifyAccountPassword(me.id, password))) return jsonError("Şifre hatalı.", 403);
  if (!(await isValidBundle({ userId: me.id, keyId, encryptionKey, signingKey }))) {
    return jsonError("Anahtar geçersiz.", 400);
  }

  if (!(await publishKey({ userId: me.id, keyId, encryptionKey, signingKey, backup, expectedCurrentKeyId }))) {
    return jsonError("Hesabınızın anahtarı başka bir cihazda değişti.", 409);
  }

  const contactIds = await getContactIds(me.id);
  getIO()
    ?.to([me.id, ...contactIds].map(userRoom))
    .emit("keys:updated", { userId: me.id, keyId });
  return NextResponse.json({ ok: true }, { status: 201 });
}
