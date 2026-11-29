import { NextResponse } from "next/server";
import { getCurrentUser, jsonError, unauthorized } from "@/lib/auth";
import { hashSecret, verifyAccountPassword } from "@/lib/better-auth";
import { t } from "@/lib/i18n";
import { logger } from "@/lib/logger";
import { hitLimit } from "@/lib/rate-limit";
import { setRecoverySchema } from "@/lib/validation";
import { recoveryStatus, saveRecovery } from "@/server/account-service";

export async function GET() {
  const me = await getCurrentUser();
  if (!me) return unauthorized();
  return NextResponse.json(await recoveryStatus(me.id));
}

/** Creates or replaces the recovery code. The code itself never arrives; only its verifier and sealed keys. */
export async function POST(request: Request) {
  const me = await getCurrentUser();
  if (!me) return unauthorized();
  if (await hitLimit(`recovery-setup:${me.id}`, 10, 60 * 60 * 1000)) {
    return jsonError(t.errors.tooManyAttemptsLater, 429);
  }

  const parsed = setRecoverySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(t.errors.invalidRequest, 400);
  const { password, verifier, keyId, backup } = parsed.data;
  if (!(await verifyAccountPassword(me.id, password))) return jsonError(t.errors.wrongPassword, 403, "password");

  const coversCurrentKey = await saveRecovery(me.id, { verifierHash: await hashSecret(verifier), keyId, backup });
  logger.info("Recovery code created", { userId: me.id, coversCurrentKey });
  return NextResponse.json({ ok: true, coversCurrentKey }, { status: 201 });
}
