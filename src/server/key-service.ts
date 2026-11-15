import { and, eq, inArray, isNull } from "drizzle-orm";
import { db } from "@/db";
import { userKeys } from "@/db/schema";
import type { KeyBackup, KeyBundle, OwnKeyRecord } from "@/lib/types";

type KeyRow = typeof userKeys.$inferSelect;

const toBundle = (row: KeyRow): KeyBundle => ({
  userId: row.userId,
  keyId: row.keyId,
  encryptionKey: row.encryptionKey,
  signingKey: row.signingKey,
  current: row.retiredAt === null,
});

/** Yedek bu sorguda yer almaz; yalnızca sahibine getOwnKey ile verilir. */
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

/** Yeni anahtarı güncel yapar; eskisini emekli edip yedeğini siler. Araya başka anahtar girdiyse false döner. */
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
      return true;
    });
  } catch (error) {
    // İki cihaz aynı anda ilk anahtarını yayımlarsa kilitlenecek satır yoktur; karar benzersiz indekste verilir.
    for (let cause = error; cause instanceof Error; cause = cause.cause) {
      if ((cause as Error & { code?: string }).code === "23505") return false;
    }
    throw error;
  }
}
