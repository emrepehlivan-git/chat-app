import { and, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { db } from "@/db";
import { accounts, attachments, conversationMembers, messages, recoveryCodes, sessions, userKeys, users } from "@/db/schema";
import type { KeyBackup, RecoveryBackup } from "@/lib/types";
import { removeAttachmentFiles } from "./attachment-store";
import { getContactIds, settleConversationsAfterLeave } from "./chat-service";
import { emitConversationUpdated } from "./conversation-events";
import { getIO, sessionRoom, userRoom } from "./io";

/**
 * Permanently deletes an account: sessions, keys, memberships, sent messages and attachments. Other
 * members' messages remain; conversations left with no one and emptied groups are deleted too. Used by
 * the account owner (DELETE /api/users/me) and by moderators.
 */
export async function deleteAccount(userId: string) {
  const [memberships, contactIds, files] = await Promise.all([
    db
      .select({ conversationId: conversationMembers.conversationId })
      .from(conversationMembers)
      .where(eq(conversationMembers.userId, userId)),
    getContactIds(userId),
    db
      .select({ id: attachments.id })
      .from(attachments)
      .where(
        or(
          eq(attachments.uploaderId, userId),
          inArray(
            attachments.messageId,
            db.select({ id: messages.id }).from(messages).where(eq(messages.senderId, userId)),
          ),
        ),
      ),
  ]);

  // Everything else (sessions, messages, attachments, reactions, blocks) goes with the foreign keys.
  // Groups are settled in the same transaction, so a failure cannot leave a group without an admin.
  // An upload racing this deletion loses its row; purgeStrayFiles removes its file later.
  const settled = await db.transaction(async (tx) => {
    const deleted = await tx.delete(users).where(eq(users.id, userId)).returning({ id: users.id });
    if (deleted.length === 0) return null;
    return settleConversationsAfterLeave(
      tx,
      memberships.map((m) => m.conversationId),
    );
  });
  if (!settled) return null;

  const io = getIO();
  io?.in(userRoom(userId)).disconnectSockets(true);
  if (contactIds.length > 0) {
    io?.to(contactIds.map(userRoom)).emit("presence:update", { userId, online: false });
  }
  for (const result of settled) {
    if (!result.deleted) emitConversationUpdated(result.conversationId, result.memberIds);
  }
  await removeAttachmentFiles([...files.map((f) => f.id), ...settled.flatMap((r) => r.attachmentIds)]);
  return { conversations: memberships.length, files: files.length };
}

/** Deletes every session of the user (optionally but one) and drops their sockets. Returns the count. */
export async function revokeSessions(userId: string, exceptSessionId?: string) {
  const revoked = await db
    .delete(sessions)
    .where(and(eq(sessions.userId, userId), exceptSessionId ? ne(sessions.id, exceptSessionId) : undefined))
    .returning({ id: sessions.id });
  const io = getIO();
  if (revoked.length > 0) io?.in(revoked.map((s) => sessionRoom(s.id))).disconnectSockets(true);
  return revoked.length;
}

/** A ban signs the user out everywhere; src/lib/better-auth.ts refuses new sessions while it lasts. */
export async function setBanned(userId: string, banned: boolean) {
  const [row] = await db
    .update(users)
    .set({ bannedAt: banned ? new Date() : null })
    .where(eq(users.id, userId))
    .returning({ id: users.id });
  if (!row) return false;
  if (banned) {
    await revokeSessions(userId);
    getIO()?.in(userRoom(userId)).disconnectSockets(true);
  }
  return true;
}

export async function isBanned(userId: string) {
  const [row] = await db.select({ bannedAt: users.bannedAt }).from(users).where(eq(users.id, userId)).limit(1);
  return Boolean(row?.bannedAt);
}

export async function isAdmin(userId: string) {
  const [row] = await db.select({ isAdmin: users.isAdmin }).from(users).where(eq(users.id, userId)).limit(1);
  return Boolean(row?.isAdmin);
}

// ---------------------------------------------------------------------------------------------
// Recovery codes

export async function recoveryStatus(userId: string) {
  const [row] = await db
    .select({ keyId: recoveryCodes.keyId, createdAt: recoveryCodes.createdAt, currentKeyId: userKeys.keyId })
    .from(recoveryCodes)
    .leftJoin(userKeys, and(eq(userKeys.userId, recoveryCodes.userId), isNull(userKeys.retiredAt)))
    .where(eq(recoveryCodes.userId, userId))
    .limit(1);
  if (!row) return { configured: false as const };
  return {
    configured: true as const,
    coversCurrentKey: row.keyId !== null && row.keyId === row.currentKeyId,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Replaces the user's recovery code. The backup is only kept if it belongs to the current key. */
export async function saveRecovery(
  userId: string,
  input: { verifierHash: string; keyId?: string; backup?: RecoveryBackup },
) {
  const [current] = await db
    .select({ keyId: userKeys.keyId })
    .from(userKeys)
    .where(and(eq(userKeys.userId, userId), isNull(userKeys.retiredAt)))
    .limit(1);
  const covers = Boolean(input.backup && input.keyId && current?.keyId === input.keyId);
  const values = {
    verifierHash: input.verifierHash,
    keyId: covers ? input.keyId! : null,
    backup: covers ? input.backup! : null,
    createdAt: new Date(),
  };
  await db
    .insert(recoveryCodes)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: recoveryCodes.userId, set: values });
  return covers;
}

/** The recovery record for a username, with the current public key; null if there is none. */
export async function findRecovery(username: string) {
  const [row] = await db
    .select({
      userId: users.id,
      verifierHash: recoveryCodes.verifierHash,
      backupKeyId: recoveryCodes.keyId,
      backup: recoveryCodes.backup,
      keyId: userKeys.keyId,
      encryptionKey: userKeys.encryptionKey,
      signingKey: userKeys.signingKey,
    })
    .from(users)
    .innerJoin(recoveryCodes, eq(recoveryCodes.userId, users.id))
    .leftJoin(userKeys, and(eq(userKeys.userId, users.id), isNull(userKeys.retiredAt)))
    .where(eq(users.username, username))
    .limit(1);
  if (!row) return null;
  const key =
    row.keyId && row.encryptionKey && row.signingKey
      ? { userId: row.userId, keyId: row.keyId, encryptionKey: row.encryptionKey, signingKey: row.signingKey }
      : null;
  return {
    userId: row.userId,
    verifierHash: row.verifierHash,
    key,
    backup: key && row.backupKeyId === key.keyId ? row.backup : null,
  };
}

/**
 * Sets the new password, consumes the code and signs the user out everywhere. With `keyBackup` for the
 * current key the encryption key carries over; otherwise the old password backup is dropped (it can no
 * longer be opened) and the next sign-in creates a new key.
 */
export async function resetPasswordWithRecovery(
  userId: string,
  passwordHash: string,
  keyBackup?: { keyId: string; backup: KeyBackup },
) {
  const revoked = await db.transaction(async (tx) => {
    const now = new Date();
    await tx
      .update(accounts)
      .set({ password: passwordHash, updatedAt: now })
      .where(and(eq(accounts.userId, userId), eq(accounts.providerId, "credential")));
    const [current] = await tx
      .select({ keyId: userKeys.keyId })
      .from(userKeys)
      .where(and(eq(userKeys.userId, userId), isNull(userKeys.retiredAt)))
      .for("update");
    if (current) {
      await tx
        .update(userKeys)
        .set({ backup: keyBackup?.keyId === current.keyId ? keyBackup.backup : null })
        .where(and(eq(userKeys.userId, userId), eq(userKeys.keyId, current.keyId)));
    }
    await tx.delete(recoveryCodes).where(eq(recoveryCodes.userId, userId));
    return tx.delete(sessions).where(eq(sessions.userId, userId)).returning({ id: sessions.id });
  });
  const io = getIO();
  if (revoked.length > 0) io?.in(revoked.map((s) => sessionRoom(s.id))).disconnectSockets(true);
  return { keyKept: Boolean(keyBackup) };
}
