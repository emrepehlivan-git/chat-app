import type { KeyBackup, KeyBundle, MessageEnvelope } from "@/lib/types";

/**
 * End-to-end encryption primitives. Uses WebCrypto only, so it runs both in the browser and in Node.
 *
 * Every user has an identity: ECDH P-256 for encryption and ECDSA P-256 for signing.
 * Each message is encrypted with a random content key using AES-256-GCM. The content key is wrapped for
 * every recipient's identity key (the sender included) with an ephemeral ECDH key and HKDF, and the
 * envelope is signed with the sender's key. Conversation, sender and clientId are bound into the
 * encryption, so the server cannot move a message to another conversation or forge its author.
 */

const VERSION = 2;
// Domain-separation labels baked into every key and envelope. Never change them: existing keys and
// messages would no longer derive or verify.
const WRAP_INFO = "sohbet-e2e/v1/wrap";
const BACKUP_INFO = "sohbet-e2e/v1/backup";
const KEY_ID_LABEL = "sohbet-e2e/v1/key-id";
const SAFETY_LABEL = "sohbet-e2e/v1/safety-number";
const ECDH = { name: "ECDH", namedCurve: "P-256" } as const;
const ECDSA = { name: "ECDSA", namedCurve: "P-256" } as const;
const ECDSA_SIGN = { name: "ECDSA", hash: "SHA-256" } as const;
const BACKUP_VERSION = 2;
const PBKDF2_ITERATIONS = 600_000; // OWASP's recommendation for PBKDF2-SHA256.

const encoder = new TextEncoder();
const decoder = new TextDecoder();
type Bytes = Uint8Array<ArrayBuffer>;

export const utf8 = (text: string): Bytes => encoder.encode(text) as Bytes;
export const randomBytes = (length: number): Bytes => crypto.getRandomValues(new Uint8Array(length));

export function toBase64(bytes: ArrayBuffer | Uint8Array) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (let i = 0; i < view.length; i += 0x8000) {
    binary += String.fromCharCode(...view.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export function fromBase64(text: string): Bytes {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** crypto.subtle only exists in secure contexts (HTTPS or localhost). */
export const isE2ESupported = () =>
  typeof crypto !== "undefined" && Boolean(crypto.subtle) && typeof indexedDB !== "undefined";

export type Identity = {
  userId: string;
  keyId: string;
  encryptionKey: string;
  signingKey: string;
  // Non-extractable keys: even an XSS cannot copy them out.
  encryptionPrivate: CryptoKey;
  signingPrivate: CryptoKey;
};

type PublicBundle = Pick<KeyBundle, "userId" | "keyId" | "encryptionKey" | "signingKey">;

/** The key id is a digest bound to the user and the public keys; the server cannot swap keys without breaking it. */
export async function computeKeyId(userId: string, encryptionKey: string, signingKey: string) {
  const data = utf8(JSON.stringify([KEY_ID_LABEL, userId, encryptionKey, signingKey]));
  return toBase64(await crypto.subtle.digest("SHA-256", data));
}

const importEncryptionPublic = (key: string) =>
  crypto.subtle.importKey("raw", fromBase64(key), ECDH, false, []);
const importSigningPublic = (key: string) =>
  crypto.subtle.importKey("raw", fromBase64(key), ECDSA, false, ["verify"]);

/** Checks that the key id matches and that the public keys are valid curve points. */
export async function isValidBundle(bundle: PublicBundle) {
  try {
    await importEncryptionPublic(bundle.encryptionKey);
    await importSigningPublic(bundle.signingKey);
    return (await computeKeyId(bundle.userId, bundle.encryptionKey, bundle.signingKey)) === bundle.keyId;
  } catch {
    return false;
  }
}

export async function deriveAesKey(secret: Bytes, salt: Bytes, info: string) {
  const material = await crypto.subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: utf8(info) },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

const backupAad = (userId: string, keyId: string) => utf8(JSON.stringify([BACKUP_INFO, userId, keyId]));

async function importPrivateKeys(jwk: { encryption: JsonWebKey; signing: JsonWebKey }) {
  const [encryptionPrivate, signingPrivate] = await Promise.all([
    crypto.subtle.importKey("jwk", jwk.encryption, ECDH, false, ["deriveBits"]),
    crypto.subtle.importKey("jwk", jwk.signing, ECDSA, false, ["sign"]),
  ]);
  return { encryptionPrivate, signingPrivate };
}

export type PrivateJwk = { encryption: JsonWebKey; signing: JsonWebKey };

async function deriveBackupKey(password: string, salt: Bytes, iterations: number) {
  const material = await crypto.subtle.importKey("raw", utf8(password.normalize("NFC")), "PBKDF2", false, [
    "deriveKey",
  ]);
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    material,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export async function sealBackup(jwk: PrivateJwk, userId: string, keyId: string, password: string): Promise<KeyBackup> {
  const salt = randomBytes(32);
  const iv = randomBytes(12);
  const backupKey = await deriveBackupKey(password, salt, PBKDF2_ITERATIONS);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: backupAad(userId, keyId) },
    backupKey,
    utf8(JSON.stringify(jwk)),
  );
  return {
    v: BACKUP_VERSION,
    iterations: PBKDF2_ITERATIONS,
    salt: toBase64(salt),
    iv: toBase64(iv),
    ciphertext: toBase64(ciphertext),
  };
}

/** Returns null if the password is wrong. */
export async function openBackup(bundle: PublicBundle, backup: KeyBackup, password: string): Promise<PrivateJwk | null> {
  if (backup.v !== BACKUP_VERSION || !backup.iterations) return null;
  try {
    const backupKey = await deriveBackupKey(password, fromBase64(backup.salt), backup.iterations);
    const plaintext = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: fromBase64(backup.iv),
        additionalData: backupAad(bundle.userId, bundle.keyId),
      },
      backupKey,
      fromBase64(backup.ciphertext),
    );
    return JSON.parse(decoder.decode(plaintext)) as PrivateJwk;
  } catch {
    return null;
  }
}

/** Creates a new identity. Private keys are in memory unwrapped only briefly, to encrypt the backup. */
export async function createIdentity(userId: string, password: string) {
  const encryption = await crypto.subtle.generateKey(ECDH, true, ["deriveBits"]);
  const signing = await crypto.subtle.generateKey(ECDSA, true, ["sign", "verify"]);
  const encryptionKey = toBase64(await crypto.subtle.exportKey("raw", encryption.publicKey));
  const signingKey = toBase64(await crypto.subtle.exportKey("raw", signing.publicKey));
  const keyId = await computeKeyId(userId, encryptionKey, signingKey);

  const jwk: PrivateJwk = {
    encryption: await crypto.subtle.exportKey("jwk", encryption.privateKey),
    signing: await crypto.subtle.exportKey("jwk", signing.privateKey),
  };
  const identity: Identity = {
    userId,
    keyId,
    encryptionKey,
    signingKey,
    ...(await importPrivateKeys(jwk)),
  };
  return { identity, backup: await sealBackup(jwk, userId, keyId, password) };
}

/** Opens the backup with the account password. Returns null if the password is wrong or the backup does not match the public keys. */
export async function restoreIdentity(
  bundle: PublicBundle,
  backup: KeyBackup,
  password: string,
): Promise<Identity | null> {
  if (!(await isValidBundle(bundle))) return null;
  const jwk = await openBackup(bundle, backup, password);
  return jwk && identityFromJwk(bundle, jwk);
}

/**
 * Turns private keys into an identity after checking them against the published bundle: the server must
 * not hand us someone else's backup, so the private keys' public halves must match the published ones.
 */
export async function identityFromJwk(bundle: PublicBundle, jwk: PrivateJwk): Promise<Identity | null> {
  try {
    const publicOf = async (key: JsonWebKey, algorithm: typeof ECDH | typeof ECDSA, usages: KeyUsage[]) => {
      const { d: _private, key_ops: _ops, ...publicJwk } = key;
      const imported = await crypto.subtle.importKey("jwk", publicJwk, algorithm, true, usages);
      return toBase64(await crypto.subtle.exportKey("raw", imported));
    };
    if (
      !(await isValidBundle(bundle)) ||
      (await publicOf(jwk.encryption, ECDH, [])) !== bundle.encryptionKey ||
      (await publicOf(jwk.signing, ECDSA, ["verify"])) !== bundle.signingKey
    ) {
      return null;
    }
    return {
      userId: bundle.userId,
      keyId: bundle.keyId,
      encryptionKey: bundle.encryptionKey,
      signingKey: bundle.signingKey,
      ...(await importPrivateKeys(jwk)),
    };
  } catch {
    return null;
  }
}

/** Re-encrypts the backup with the new password on a password change. Returns null if the current password is wrong. */
export async function resealBackup(
  bundle: PublicBundle,
  backup: KeyBackup,
  currentPassword: string,
  newPassword: string,
) {
  const jwk = await openBackup(bundle, backup, currentPassword);
  return jwk && sealBackup(jwk, bundle.userId, bundle.keyId, newPassword);
}

export type MessageContext = { conversationId: string; senderId: string; clientId: string };

const contentAad = (version: MessageEnvelope["v"], context: MessageContext, senderKeyId: string) =>
  utf8(JSON.stringify([version, context.conversationId, context.senderId, context.clientId, senderKeyId]));

const wrapInfo = (userId: string, keyId: string) => JSON.stringify([WRAP_INFO, userId, keyId]);

/** Field order and scope are fixed; the recipient list is part of the signature too. */
function signedBytes(context: MessageContext, envelope: Omit<MessageEnvelope, "signature">) {
  return utf8(
    JSON.stringify([
      envelope.v,
      context.conversationId,
      context.senderId,
      context.clientId,
      envelope.senderKeyId,
      envelope.ephemeralKey,
      envelope.iv,
      envelope.ciphertext,
      envelope.recipients.map((r) => [r.userId, r.keyId, r.iv, r.wrappedKey]),
    ]),
  );
}

export async function encryptMessage(
  plaintext: string,
  context: MessageContext,
  sender: Identity,
  recipients: PublicBundle[],
  version: MessageEnvelope["v"] = VERSION,
): Promise<MessageEnvelope> {
  const aad = contentAad(version, context, sender.keyId);
  const contentKeyBytes = randomBytes(32);
  const contentKey = await crypto.subtle.importKey("raw", contentKeyBytes, "AES-GCM", false, ["encrypt"]);
  const iv = randomBytes(12);
  const ciphertext = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: aad },
    contentKey,
    utf8(plaintext),
  );

  const ephemeral = await crypto.subtle.generateKey(ECDH, false, ["deriveBits"]);
  const ephemeralRaw = new Uint8Array(await crypto.subtle.exportKey("raw", ephemeral.publicKey));

  const wrapped = await Promise.all(
    recipients.map(async (recipient) => {
      const shared = await crypto.subtle.deriveBits(
        { name: "ECDH", public: await importEncryptionPublic(recipient.encryptionKey) },
        ephemeral.privateKey,
        256,
      );
      const wrapKey = await deriveAesKey(
        new Uint8Array(shared),
        ephemeralRaw,
        wrapInfo(recipient.userId, recipient.keyId),
      );
      const wrapIv = randomBytes(12);
      const wrappedKey = await crypto.subtle.encrypt(
        { name: "AES-GCM", iv: wrapIv, additionalData: aad },
        wrapKey,
        contentKeyBytes,
      );
      return {
        userId: recipient.userId,
        keyId: recipient.keyId,
        iv: toBase64(wrapIv),
        wrappedKey: toBase64(wrappedKey),
      };
    }),
  );

  const unsigned = {
    v: version,
    senderKeyId: sender.keyId,
    ephemeralKey: toBase64(ephemeralRaw),
    iv: toBase64(iv),
    ciphertext: toBase64(ciphertext),
    recipients: wrapped,
  } as const;
  const signature = await crypto.subtle.sign(
    ECDSA_SIGN,
    sender.signingPrivate,
    signedBytes(context, unsigned),
  );
  return { ...unsigned, signature: toBase64(signature) };
}

/** Decrypts nothing before verifying the signature. Throws on failure. */
export async function decryptMessage(
  envelope: MessageEnvelope,
  context: MessageContext,
  me: Identity,
  senderSigningKey: string,
): Promise<string> {
  if (envelope.v !== 1 && envelope.v !== 2) throw new Error("Unsupported envelope version.");
  const { signature, ...unsigned } = envelope;
  const valid = await crypto.subtle.verify(
    ECDSA_SIGN,
    await importSigningPublic(senderSigningKey),
    fromBase64(signature),
    signedBytes(context, unsigned),
  );
  if (!valid) throw new Error("Invalid signature.");

  const entry = envelope.recipients.find((r) => r.userId === me.userId && r.keyId === me.keyId);
  if (!entry) throw new Error("Message is not encrypted for this key.");

  const aad = contentAad(envelope.v, context, envelope.senderKeyId);
  const ephemeralRaw = fromBase64(envelope.ephemeralKey);
  const shared = await crypto.subtle.deriveBits(
    { name: "ECDH", public: await importEncryptionPublic(envelope.ephemeralKey) },
    me.encryptionPrivate,
    256,
  );
  const wrapKey = await deriveAesKey(new Uint8Array(shared), ephemeralRaw, wrapInfo(me.userId, me.keyId));
  const contentKeyBytes = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(entry.iv), additionalData: aad },
    wrapKey,
    fromBase64(entry.wrappedKey),
  );
  const contentKey = await crypto.subtle.importKey("raw", contentKeyBytes, "AES-GCM", false, ["decrypt"]);
  const plaintext = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64(envelope.iv), additionalData: aad },
    contentKey,
    fromBase64(envelope.ciphertext),
  );
  return decoder.decode(plaintext);
}

/**
 * Encrypts a file with its own random key. Because the key travels inside the signed message, the
 * server cannot alter the file or swap it for another one: the GCM tag would not match.
 */
export async function encryptAttachment(plaintext: ArrayBuffer) {
  const keyBytes = randomBytes(32);
  const key = await crypto.subtle.importKey("raw", keyBytes, "AES-GCM", false, ["encrypt"]);
  const iv = randomBytes(12);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plaintext);
  return { ciphertext, key: toBase64(keyBytes), iv: toBase64(iv) };
}

export async function decryptAttachment(ciphertext: ArrayBuffer, key: string, iv: string) {
  const imported = await crypto.subtle.importKey("raw", fromBase64(key), "AES-GCM", false, ["decrypt"]);
  return crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(iv) }, imported, ciphertext);
}

/**
 * A 60-digit number both people see identically. Comparing it over another channel proves the
 * server in between did not swap keys.
 */
export async function safetyNumber(
  a: { userId: string; keyId: string },
  b: { userId: string; keyId: string },
) {
  const parties = [a, b]
    .map((party) => [party.userId, party.keyId])
    .sort(([x], [y]) => (x < y ? -1 : 1));
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-512", utf8(JSON.stringify([SAFETY_LABEL, parties]))),
  );
  const groups: string[] = [];
  for (let i = 0; i < 12; i++) {
    const value = (digest[i * 3] << 16) | (digest[i * 3 + 1] << 8) | digest[i * 3 + 2];
    groups.push(String(value % 100_000).padStart(5, "0"));
  }
  return groups.join(" ");
}
