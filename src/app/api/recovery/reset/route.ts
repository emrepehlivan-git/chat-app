import { NextResponse } from "next/server";
import { jsonError } from "@/lib/auth";
import { auth } from "@/lib/better-auth";
import { t } from "@/lib/i18n";
import { logger } from "@/lib/logger";
import { recoveryResetSchema } from "@/lib/validation";
import { resetPasswordWithRecovery } from "@/server/account-service";
import { checkRecoveryRequest } from "@/server/recovery-guard";

/** Step 2 of a reset: sets the new password, consumes the code and signs out every device. */
export async function POST(request: Request) {
  const parsed = recoveryResetSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path[0] === "newPassword" ? "newPassword" : undefined;
    return jsonError(field ? issue.message : t.errors.recovery.failed, 400, field);
  }
  const { username, verifier, newPassword, keyBackup } = parsed.data;

  const result = await checkRecoveryRequest(username, verifier);
  if ("error" in result) return result.error;
  const { record } = result;

  // A backup for any key but the current one would be useless; drop it instead of storing it.
  const usable = keyBackup && record.key?.keyId === keyBackup.keyId ? keyBackup : undefined;
  const { password } = await auth.$context;
  const { keyKept } = await resetPasswordWithRecovery(record.userId, await password.hash(newPassword), usable);
  logger.info("Password reset with a recovery code", { userId: record.userId, keyKept });
  return NextResponse.json({ ok: true, keyKept });
}
