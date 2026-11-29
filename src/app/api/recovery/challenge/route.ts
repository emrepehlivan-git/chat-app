import { NextResponse } from "next/server";
import { jsonError } from "@/lib/auth";
import { t } from "@/lib/i18n";
import { recoveryChallengeSchema } from "@/lib/validation";
import { checkRecoveryRequest } from "@/server/recovery-guard";

/**
 * Step 1 of a reset: with a valid code, returns the public key and the recovery backup so the browser can
 * reopen the private keys and seal them with the new password before step 2.
 */
export async function POST(request: Request) {
  const parsed = recoveryChallengeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(t.errors.recovery.failed, 400);

  const result = await checkRecoveryRequest(parsed.data.username, parsed.data.verifier);
  if ("error" in result) return result.error;
  const { key, backup } = result.record;
  return NextResponse.json({ key, backup });
}
