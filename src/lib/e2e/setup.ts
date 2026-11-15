import { ApiError, api } from "@/lib/api-client";
import { createIdentity, type Identity, resealBackup, restoreIdentity } from "./crypto";
import { loadIdentity, saveIdentity } from "./store";

export class WrongPasswordError extends Error {}

/**
 * Bu cihazda kullanıcının kimliğini hazırlar: cihazda varsa onu kullanır, yoksa yedeği hesap şifresiyle açar,
 * hiç yoksa yenisini oluşturur. Eski kurtarma anahtarlı (v1) yedek şifreyle açılamayacağı için yenilenir.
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
      // Başka bir cihaz aynı anda anahtar yayımladı: onunkini kullan.
      if (error instanceof ApiError && error.status === 409 && attempt === 0) continue;
      throw error;
    }
    await saveIdentity(identity);
    return identity;
  }
}

/** Şifre değiştirilirken yedeği yeni şifreyle yeniden şifreler. Anahtar yoksa veya eski biçimdeyse yapacak iş yoktur. */
export async function resealForNewPassword(currentPassword: string, newPassword: string) {
  const { key } = await api.myKey();
  if (key?.backup?.v !== 2) return undefined;
  const backup = await resealBackup(key, key.backup, currentPassword, newPassword);
  if (!backup) throw new ApiError("Mevcut şifre hatalı.", 400, "currentPassword");
  return { keyId: key.keyId, backup };
}
