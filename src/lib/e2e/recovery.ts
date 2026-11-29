import type { KeyBackup, KeyBundle, RecoveryBackup } from "@/lib/types";
import {
  deriveAesKey,
  fromBase64,
  type Identity,
  identityFromJwk,
  type PrivateJwk,
  randomBytes,
  sealBackup,
  toBase64,
  utf8,
} from "./crypto";

/**
 * Recovery codes. A code is 160 random bits shown to the user once as 32 Crockford base32 characters.
 * The browser derives two independent values from it with HKDF:
 *  - a verifier, sent to the server and stored there hashed, which proves the user holds the code;
 *  - a backup key, which never leaves the browser and seals a copy of the private keys.
 * The server therefore can check a code but cannot open the backup with what it stores or receives.
 * The code has full entropy, so HKDF is enough; a slow password hash would add nothing.
 */

// Domain-separation labels. Never change them: existing codes would stop working.
const VERIFIER_INFO = "sohbet-e2e/v1/recovery-verifier";
const BACKUP_INFO = "sohbet-e2e/v1/recovery-backup";
const CODE_BYTES = 20;
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const RECOVERY_CODE_LENGTH = 32;

type PublicBundle = Pick<KeyBundle, "userId" | "keyId" | "encryptionKey" | "signingKey">;

function encodeBase32(bytes: Uint8Array) {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function decodeBase32(text: string) {
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of text) {
    value = (value << 5) | ALPHABET.indexOf(char);
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return new Uint8Array(bytes);
}

/** A new code, grouped for reading: XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX. */
export function generateRecoveryCode() {
  return encodeBase32(randomBytes(CODE_BYTES)).match(/.{4}/g)!.join("-");
}

/**
 * Accepts what a person might type: any case, spaces or dashes, and the letters Crockford base32 treats
 * as look-alikes (O for 0, I and L for 1). Returns null if it cannot be a code.
 */
export function normalizeRecoveryCode(input: string) {
  const cleaned = input
    .toUpperCase()
    .replace(/[\s-]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  if (cleaned.length !== RECOVERY_CODE_LENGTH || [...cleaned].some((c) => !ALPHABET.includes(c))) return null;
  return cleaned;
}

const codeBytes = (code: string) => {
  const normalized = normalizeRecoveryCode(code);
  if (!normalized) throw new Error("Invalid recovery code.");
  return decodeBase32(normalized).slice(0, CODE_BYTES) as Uint8Array<ArrayBuffer>;
};

/** The value the server checks. Deterministic, so the same code always proves the same thing. */
export async function recoveryVerifier(code: string) {
  const material = await crypto.subtle.importKey("raw", codeBytes(code), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: utf8(VERIFIER_INFO) },
    material,
    256,
  );
  return toBase64(bits);
}

const backupAad = (userId: string, keyId: string) => utf8(JSON.stringify([BACKUP_INFO, userId, keyId]));

export async function sealRecoveryBackup(jwk: PrivateJwk, bundle: PublicBundle, code: string): Promise<RecoveryBackup> {
  const salt = randomBytes(32);
  const iv = randomBytes(12);
  const key = await deriveAesKey(codeBytes(code), salt, BACKUP_INFO);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: backupAad(bundle.userId, bundle.keyId) },
    key,
    utf8(JSON.stringify(jwk)),
  );
  return { v: 1, salt: toBase64(salt), iv: toBase64(iv), ciphertext: toBase64(ciphertext) };
}

/** Opens the recovery backup and checks it against the published keys. Null if the code or backup is wrong. */
export async function openRecoveryBackup(
  bundle: PublicBundle,
  backup: RecoveryBackup,
  code: string,
): Promise<{ identity: Identity; jwk: PrivateJwk } | null> {
  if (backup.v !== 1) return null;
  try {
    const key = await deriveAesKey(codeBytes(code), fromBase64(backup.salt), BACKUP_INFO);
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(backup.iv), additionalData: backupAad(bundle.userId, bundle.keyId) },
      key,
      fromBase64(backup.ciphertext),
    );
    const jwk = JSON.parse(new TextDecoder().decode(plaintext)) as PrivateJwk;
    const identity = await identityFromJwk(bundle, jwk);
    return identity && { identity, jwk };
  } catch {
    return null;
  }
}

/** After a reset, the password backup is rebuilt from the recovered keys with the new password. */
export const sealPasswordBackup = (jwk: PrivateJwk, bundle: PublicBundle, password: string): Promise<KeyBackup> =>
  sealBackup(jwk, bundle.userId, bundle.keyId, password);
