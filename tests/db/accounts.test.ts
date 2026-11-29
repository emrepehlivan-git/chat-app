import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, beforeEach, describe, test } from "node:test";
import { eq } from "drizzle-orm";
import { db, pool } from "@/db";
import { accounts, recoveryCodes, sessions, userKeys, userReports, users } from "@/db/schema";
import type { KeyBackup, RecoveryBackup } from "@/lib/types";
import {
  deleteAccount,
  findRecovery,
  isBanned,
  recoveryStatus,
  resetPasswordWithRecovery,
  saveRecovery,
  setBanned,
} from "@/server/account-service";
import { decodeReportCursor, listReports, setAdminByUsername, setReportResolved } from "@/server/admin-service";
import { createGroupConversation } from "@/server/chat-service";
import { publishKey } from "@/server/key-service";
import { createUser, resetDatabase, setKey } from "./helpers";

beforeEach(resetDatabase);
after(() => pool.end());

const backup: RecoveryBackup = { v: 1, salt: "AAAA", iv: "AAAA", ciphertext: "AAAA" };
const passwordBackup: KeyBackup = { v: 2, iterations: 600_000, salt: "AAAA", iv: "AAAA", ciphertext: "BBBB" };

async function addSession(userId: string) {
  const [row] = await db
    .insert(sessions)
    .values({ userId, token: randomUUID(), expiresAt: new Date(Date.now() + 86_400_000) })
    .returning({ id: sessions.id });
  return row.id;
}

const sessionCount = async (userId: string) =>
  (await db.select().from(sessions).where(eq(sessions.userId, userId))).length;

describe("bans", () => {
  test("banning revokes every session; unbanning only lifts the flag", async () => {
    const a = await createUser("Alice");
    await addSession(a);
    await addSession(a);

    assert.equal(await setBanned(a, true), true);
    assert.equal(await isBanned(a), true);
    assert.equal(await sessionCount(a), 0);

    assert.equal(await setBanned(a, false), true);
    assert.equal(await isBanned(a), false);
    assert.equal(await setBanned(randomUUID(), true), false, "unknown user");
  });
});

describe("recovery codes", () => {
  test("the backup is kept only when it belongs to the current key", async () => {
    const a = await createUser("Alice", { withKey: false });
    await setKey(a, "k1");
    assert.equal(await saveRecovery(a, { verifierHash: "h", keyId: "k1", backup }), true);
    const status = await recoveryStatus(a);
    assert.equal(status.configured && status.coversCurrentKey, true);

    assert.equal(await saveRecovery(a, { verifierHash: "h2", keyId: "old", backup }), false);
    const [row] = await db.select().from(recoveryCodes).where(eq(recoveryCodes.userId, a));
    assert.equal(row.verifierHash, "h2", "replaced");
    assert.equal(row.backup, null);
  });

  test("publishing a new key drops the recovery backup but keeps the code", async () => {
    const a = await createUser("Alice", { withKey: false });
    await setKey(a, "k1");
    await saveRecovery(a, { verifierHash: "h", keyId: "k1", backup });
    assert.equal(
      await publishKey({
        userId: a,
        keyId: "k2",
        encryptionKey: "e",
        signingKey: "s",
        backup: passwordBackup,
        expectedCurrentKeyId: "k1",
      }),
      true,
    );
    const status = await recoveryStatus(a);
    assert.equal(status.configured && status.coversCurrentKey, false);
    const record = await findRecovery((await db.select().from(users).where(eq(users.id, a)))[0].username);
    assert.equal(record?.key?.keyId, "k2");
    assert.equal(record?.backup, null);
  });

  test("findRecovery returns nothing for a user without a code or an unknown username", async () => {
    const a = await createUser("Alice");
    const [{ username }] = await db.select({ username: users.username }).from(users).where(eq(users.id, a));
    assert.equal(await findRecovery(username), null);
    assert.equal(await findRecovery("nobody_here"), null);
  });

  test("a reset sets the password, keeps the key with a matching backup, consumes the code and signs out", async () => {
    const a = await createUser("Alice", { withKey: false });
    await setKey(a, "k1");
    await db.insert(accounts).values({ accountId: a, providerId: "credential", userId: a, password: "old" });
    await saveRecovery(a, { verifierHash: "h", keyId: "k1", backup });
    await addSession(a);

    assert.deepEqual(await resetPasswordWithRecovery(a, "new-hash", { keyId: "k1", backup: passwordBackup }), {
      keyKept: true,
    });
    const [account] = await db.select().from(accounts).where(eq(accounts.userId, a));
    const [key] = await db.select().from(userKeys).where(eq(userKeys.userId, a));
    assert.equal(account.password, "new-hash");
    assert.deepEqual(key.backup, passwordBackup);
    assert.equal((await db.select().from(recoveryCodes).where(eq(recoveryCodes.userId, a))).length, 0);
    assert.equal(await sessionCount(a), 0);
  });

  test("a reset without a backup for the current key drops the old password backup", async () => {
    const a = await createUser("Alice", { withKey: false });
    await db.insert(userKeys).values({ userId: a, keyId: "k1", encryptionKey: "e", signingKey: "s", backup: passwordBackup });
    await saveRecovery(a, { verifierHash: "h" });
    await resetPasswordWithRecovery(a, "new-hash", { keyId: "other", backup: passwordBackup });
    const [key] = await db.select().from(userKeys).where(eq(userKeys.userId, a));
    assert.equal(key.backup, null, "the next sign-in creates a new key instead of failing on the old backup");
  });
});

describe("moderation", () => {
  async function report(reporterId: string, reportedId: string, createdAt: Date) {
    const [row] = await db
      .insert(userReports)
      .values({ reporterId, reportedId, reason: "spam", createdAt })
      .returning({ id: userReports.id });
    return row.id;
  }

  test("pages through open reports without skipping rows that share a millisecond", async () => {
    const [a, b] = await Promise.all([createUser("Alice"), createUser("Bob")]);
    const sameMs = new Date("2026-01-01T10:00:00.123Z");
    const ids = new Set<string>();
    for (let i = 0; i < 30; i++) ids.add(await report(a, b, i < 10 ? sameMs : new Date(sameMs.getTime() - i * 1000)));

    const first = await listReports("open");
    assert.equal(first.reports.length, 25);
    assert.ok(first.nextCursor);
    const second = await listReports("open", decodeReportCursor(first.nextCursor)!);
    assert.equal(second.nextCursor, null);
    const seen = [...first.reports, ...second.reports].map((r) => r.id);
    assert.equal(seen.length, 30);
    assert.deepEqual(new Set(seen), ids);
    assert.equal(first.reports[0].reported?.openReports, 30);
  });

  test("resolving moves a report to the resolved list with the moderator's name; reopening moves it back", async () => {
    const [a, b, mod] = await Promise.all([createUser("Alice"), createUser("Bob"), createUser("Mod")]);
    const id = await report(a, b, new Date());
    assert.equal(await setReportResolved(id, mod, true), true);
    assert.equal((await listReports("open")).reports.length, 0);
    const [resolved] = (await listReports("resolved")).reports;
    assert.match(resolved.resolvedBy ?? "", /^mod_/);

    await setReportResolved(id, mod, false);
    assert.equal((await listReports("open")).reports.length, 1);
    assert.equal(await setReportResolved(randomUUID(), mod, true), false);
  });

  test("a report outlives both accounts", async () => {
    const [a, b] = await Promise.all([createUser("Alice"), createUser("Bob")]);
    await createGroupConversation(a, "Group", [b, await createUser("Carol")]);
    await report(a, b, new Date());
    assert.ok(await deleteAccount(b));
    assert.equal(await deleteAccount(b), null, "already gone");
    const [row] = (await listReports("open")).reports;
    assert.equal(row.reported, null);
    assert.equal(row.reporter?.id, a);
  });

  test("moderator rights are granted and revoked by username", async () => {
    const a = await createUser("Alice");
    const [{ username }] = await db.select({ username: users.username }).from(users).where(eq(users.id, a));
    assert.equal(await setAdminByUsername(username.toUpperCase(), true), true);
    assert.equal((await db.select().from(users).where(eq(users.id, a)))[0].isAdmin, true);
    await setAdminByUsername(username, false);
    assert.equal((await db.select().from(users).where(eq(users.id, a)))[0].isAdmin, false);
    assert.equal(await setAdminByUsername("nobody_here", true), false);
  });
});
