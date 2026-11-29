import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { recoveryCodes, userKeys } from "@/db/schema";
import type { KeyBackup, KeyBundle, OwnKeyRecord } from "@/lib/types";

type KeyRow = typeof userKeys.$inferSelect;

const toBundle = (row: KeyRow): KeyBundle => ({
  userId: row.userId,
  keyId: row.keyId,
  encryptionKey: row.encryptionKey,
  signingKey: row.signingKey,
  current: row.retiredAt === null,
});

/** The backup is never part of this query; only its owner gets it, via getOwnKey. */
export async function listKeys(userIds: string[]) {
  if (userIds.length === 0) return [];
  const rows = await db.select().from(userKeys).where(inArray(userKeys.userId, userIds));
  return rows.map(toBundle);
}

export async function getOwnKey(userId: string): Promise<OwnKeyRecord | null> {
  const [row] = await db
    .select()
    .from(userKeys)
    .where(and(eq(userKeys.userId, userId), isNull(userKeys.retiredAt)))
    .limit(1);
  return row ? { ...toBundle(row), backup: row.backup } : null;
}

/** Makes the new key current, retiring the old one and dropping its backup. Returns false if another key got in first. */
export async function publishKey(input: {
  userId: string;
  keyId: string;
  encryptionKey: string;
  signingKey: string;
  backup: KeyBackup;
  expectedCurrentKeyId: string | null;
}) {
  const { expectedCurrentKeyId, ...values } = input;
  try {
    return await db.transaction(async (tx) => {
      const [current] = await tx
        .select({ keyId: userKeys.keyId })
        .from(userKeys)
        .where(and(eq(userKeys.userId, input.userId), isNull(userKeys.retiredAt)))
        .for("update");
      if ((current?.keyId ?? null) !== expectedCurrentKeyId) return false;

      if (current) {
        await tx
          .update(userKeys)
          .set({ retiredAt: new Date(), backup: null })
          .where(and(eq(userKeys.userId, input.userId), eq(userKeys.keyId, current.keyId)));
      }
      await tx.insert(userKeys).values(values);
      // The recovery backup sealed the old key; the code itself keeps working for password resets.
      await tx
        .update(recoveryCodes)
        .set({ keyId: null, backup: null })
        .where(eq(recoveryCodes.userId, input.userId));
      return true;
    });
  } catch (error) {
    // If two devices publish their first key at once there is no row to lock; the unique index decides.
    for (let cause = error; cause instanceof Error; cause = cause.cause) {
      if ((cause as Error & { code?: string }).code === "23505") return false;
    }
    throw error;
  }
}
