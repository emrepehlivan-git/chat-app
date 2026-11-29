import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { db } from "@/db";
import { userKeys, users } from "@/db/schema";
import type { MessageEnvelope } from "@/lib/types";
import { saveMessage } from "@/server/chat-service";

/**
 * Database tests empty every table before each test. To avoid ever touching a development or production
 * database by mistake, the database name must contain "test".
 */
const url = process.env.DATABASE_URL ?? "";
const dbName = url.split("/").at(-1)?.split("?")[0] ?? "";
if (!/test/i.test(dbName)) {
  throw new Error(`Database tests only run against a database whose name contains "test" (got: "${dbName}").`);
}

let migrated: Promise<unknown> | null = null;

export async function resetDatabase() {
  migrated ??= migrate(db, { migrationsFolder: "./drizzle" });
  await migrated;
  // Everything hanging off users and conversations (messages, memberships, attachments, keys...) cascades.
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

/** The server never reads inside the envelope; only the recipient list matters in tests. */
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
  // Placeholder envelope: these tests exercise storage, not the recipient check.
  const result = await saveMessage(
    {
      conversationId,
      senderId,
      clientId,
      envelope: fakeEnvelope([{ userId: senderId, keyId: "k" }]),
      attachmentIds: [],
    },
    { verifyRecipients: false },
  );
  if (!result) throw new Error("Message could not be saved");
  return result;
}
