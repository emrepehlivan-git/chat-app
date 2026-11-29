import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { db } from "@/db";
import { userKeys, users } from "@/db/schema";
import type { MessageEnvelope } from "@/lib/types";
import { saveMessage } from "@/server/chat-service";

/**
 * Veritabanı testleri her testten önce bütün tabloları boşaltır. Yanlışlıkla geliştirme veya üretim
 * veritabanına bağlanılmasın diye veritabanı adında "test" geçmesi zorunludur.
 */
const url = process.env.DATABASE_URL ?? "";
const dbName = url.split("/").at(-1)?.split("?")[0] ?? "";
if (!/test/i.test(dbName)) {
  throw new Error(`Veritabanı testleri yalnızca adında "test" geçen veritabanında çalışır (şu an: "${dbName}").`);
}

let migrated: Promise<unknown> | null = null;

export async function resetDatabase() {
  migrated ??= migrate(db, { migrationsFolder: "./drizzle" });
  await migrated;
  // users ve conversations'a bağlı her şey (mesajlar, üyelikler, ekler, anahtarlar...) zincirleme silinir.
  await db.execute(sql`truncate table users, conversations restart identity cascade`);
}

export async function createUser(name: string, { withKey = true } = {}) {
  const username = `${name}_${randomUUID().slice(0, 6)}`.toLowerCase();
  const [user] = await db
    .insert(users)
    .values({ username, displayName: name, email: `${username}@users.invalid` })
    .returning({ id: users.id });
  if (withKey) await setKey(user.id, `key-${username}`);
  return user.id;
}

export async function setKey(userId: string, keyId: string) {
  await db
    .insert(userKeys)
    .values({ userId, keyId, encryptionKey: "e", signingKey: "s", backup: null });
  return keyId;
}

/** Sunucu zarfın içini okumaz; testte yalnızca alıcı listesi önemlidir. */
export function fakeEnvelope(recipients: { userId: string; keyId: string }[], senderKeyId = "k"): MessageEnvelope {
  return {
    v: 2,
    senderKeyId,
    ephemeralKey: "AAAA",
    iv: "AAAA",
    ciphertext: "AAAA",
    recipients: recipients.map((r) => ({ ...r, iv: "AAAA", wrappedKey: "AAAA" })),
    signature: "AAAA",
  };
}

export async function send(conversationId: string, senderId: string, clientId = randomUUID()) {
  const result = await saveMessage({
    conversationId,
    senderId,
    clientId,
    envelope: fakeEnvelope([{ userId: senderId, keyId: "k" }]),
    attachmentIds: [],
  });
  if (!result) throw new Error("Mesaj kaydedilemedi");
  return result;
}
