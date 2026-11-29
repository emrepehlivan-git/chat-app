import { ApiError, api } from "@/lib/api-client";
import type { KeyBackup } from "@/lib/types";
import { t } from "@/lib/i18n";
import { createIdentity, type Identity, openBackup, resealBackup, restoreIdentity } from "./crypto";
import {
  generateRecoveryCode,
  normalizeRecoveryCode,
  openRecoveryBackup,
  recoveryVerifier,
  sealPasswordBackup,
  sealRecoveryBackup,
} from "./recovery";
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

export class NoKeyError extends Error {}
export class InvalidRecoveryCodeError extends Error {}

/**
 * Creates a recovery code covering the current key and registers it. The private keys are taken from the
 * password backup (the local ones are non-extractable), so the account password is needed. Returns the
 * code to show the user once.
 */
export async function createRecoveryCode(password: string) {
  const { key } = await api.myKey();
  if (key?.backup?.v !== 2) throw new NoKeyError();
  const jwk = await openBackup(key, key.backup, password);
  if (!jwk) throw new WrongPasswordError();
  const code = generateRecoveryCode();
  const [verifier, backup] = await Promise.all([recoveryVerifier(code), sealRecoveryBackup(jwk, key, code)]);
  try {
    await api.setRecovery({ password, verifier, keyId: key.keyId, backup });
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) throw new WrongPasswordError();
    throw error;
  }
  return code;
}

/**
 * Resets a forgotten password with a recovery code. When the code covers the current key, the private keys
 * are reopened in the browser and sealed with the new password, so messages stay readable after sign-in.
 */
export async function resetWithRecoveryCode(input: { username: string; code: string; newPassword: string }) {
  const code = normalizeRecoveryCode(input.code);
  if (!code) throw new InvalidRecoveryCodeError();
  const username = input.username.trim().toLowerCase();
  const verifier = await recoveryVerifier(code);
  const { key, backup } = await api.recoveryChallenge({ username, verifier });

  let keyBackup: { keyId: string; backup: KeyBackup } | undefined;
  if (key && backup) {
    const opened = await openRecoveryBackup(key, backup, code);
    if (opened) keyBackup = { keyId: key.keyId, backup: await sealPasswordBackup(opened.jwk, key, input.newPassword) };
  }
  const result = await api.recoveryReset({ username, verifier, newPassword: input.newPassword, keyBackup });
  return { keyKept: result.keyKept };
}
