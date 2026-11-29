import { ApiError, api } from "@/lib/api-client";
import { t } from "@/lib/i18n";
import { createIdentity, type Identity, resealBackup, restoreIdentity } from "./crypto";
import { loadIdentity, saveIdentity } from "./store";

export class WrongPasswordError extends Error {}

/**
 * Prepares the user's identity on this device: uses the local one if present, otherwise opens the backup
 * with the account password, otherwise creates a new one. A legacy (v1, recovery-key) backup cannot be opened with the password, so it is replaced.
 */
export async function ensureIdentity(password: string): Promise<Identity> {
  for (let attempt = 0; ; attempt++) {
    const { userId, key } = await api.myKey();
    if (key?.backup?.v === 2) {
      const local = await loadIdentity(userId);
      if (local?.keyId === key.keyId) return local;
      const restored = await restoreIdentity(key, key.backup, password);
      if (!restored) throw new WrongPasswordError();
      await saveIdentity(restored);
      return restored;
    }

    const { identity, backup } = await createIdentity(userId, password);
    try {
      await api.publishKey({
        keyId: identity.keyId,
        encryptionKey: identity.encryptionKey,
        signingKey: identity.signingKey,
        backup,
        password,
        expectedCurrentKeyId: key?.keyId ?? null,
      });
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) throw new WrongPasswordError();
      // Another device published a key at the same time: use theirs.
      if (error instanceof ApiError && error.status === 409 && attempt === 0) continue;
      throw error;
    }
    await saveIdentity(identity);
    return identity;
  }
}

/** Re-encrypts the backup with the new password during a password change. Nothing to do without a key or with a legacy format. */
export async function resealForNewPassword(currentPassword: string, newPassword: string) {
  const { key } = await api.myKey();
  if (key?.backup?.v !== 2) return undefined;
  const backup = await resealBackup(key, key.backup, currentPassword, newPassword);
  if (!backup) throw new ApiError(t.errors.wrongCurrentPassword, 400, "currentPassword");
  return { keyId: key.keyId, backup };
}
