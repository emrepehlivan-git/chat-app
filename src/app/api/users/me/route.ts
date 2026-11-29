import { and, eq, inArray, isNull, ne, or } from "drizzle-orm";
import { headers } from "next/headers";
import { NextResponse } from "next/server";
import { db } from "@/db";
import { accounts, attachments, conversationMembers, messages, sessions, userKeys, users } from "@/db/schema";
import { jsonError, unauthorized } from "@/lib/auth";
import { t } from "@/lib/i18n";
import { auth, syntheticEmail, toPublicUser, verifyAccountPassword } from "@/lib/better-auth";
import { hitLimit, resetLimit } from "@/lib/rate-limit";
import { logger } from "@/lib/logger";
import { deleteAccountSchema, updateProfileSchema } from "@/lib/validation";
import { removeAttachmentFiles } from "@/server/attachment-store";
import { getContactIds, settleConversationsAfterLeave } from "@/server/chat-service";
import { emitConversationUpdated } from "@/server/conversation-events";
import { getIO, sessionRoom, userRoom } from "@/server/io";
import { getOwnKey } from "@/server/key-service";

// The email is derived from the username (src/lib/better-auth.ts); both are unique and change together.
const UNIQUE_CONSTRAINTS = new Set(["users_username_unique", "users_email_unique"]);

/** Drizzle wraps the driver error in `cause`; walk down to the actual PostgreSQL error. */
function isUsernameConflict(error: unknown) {
  for (let current = error; current instanceof Error; current = current.cause) {
    const { code, constraint } = current as Error & { code?: string; constraint?: string };
    if (code === "23505" && constraint && UNIQUE_CONSTRAINTS.has(constraint)) return true;
  }
  return false;
}

export async function PATCH(request: Request) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return unauthorized();
  const me = toPublicUser(session.user);
  if (hitLimit(`profile:${me.id}`, 20, 60_000)) return jsonError(t.errors.tooFast, 429);

  const parsed = updateProfileSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = typeof issue?.path[0] === "string" ? issue.path[0] : undefined;
    return jsonError(issue?.message ?? t.errors.invalidInput, 400, field);
  }
  const { displayName, username, currentPassword, newPassword, keyBackup } = parsed.data;

  let passwordHash: string | undefined;
  if (newPassword) {
    const limitKey = `password:${me.id}`;
    if (hitLimit(limitKey, 10, 15 * 60 * 1000)) {
      return jsonError(t.errors.tooManyAttempts15m, 429, "currentPassword");
    }
    const { password } = await auth.$context;
    const valid = await verifyAccountPassword(me.id, currentPassword ?? "");
    if (!valid) return jsonError(t.errors.wrongCurrentPassword, 400, "currentPassword");
    resetLimit(limitKey);
    passwordHash = await password.hash(newPassword);

    // If the backup stayed on the old password, new devices could not open messages; both change together.
    const ownKey = await getOwnKey(me.id);
    if (ownKey?.backup?.v === 2 && keyBackup?.keyId !== ownKey.keyId) {
      return jsonError(t.errors.account.keyChanged, 409);
    }
  }

  // Under a race the only reliable check is the database constraint. Everything runs in one transaction:
  // if the username is taken, the password does not change either.
  let result;
  try {
    result = await db.transaction(async (tx) => {
      const now = new Date();
      const [user] = await tx
        .update(users)
        .set({
          displayName,
          username,
          displayUsername: username,
          email: syntheticEmail(username),
          updatedAt: now,
        })
        .where(eq(users.id, me.id))
        .returning({ id: users.id, username: users.username, displayName: users.displayName });
      if (!passwordHash) return { user, revoked: [] };

      await tx
        .update(accounts)
        .set({ password: passwordHash, updatedAt: now })
        .where(and(eq(accounts.userId, me.id), eq(accounts.providerId, "credential")));
      if (keyBackup) {
        await tx
          .update(userKeys)
          .set({ backup: keyBackup.backup })
          .where(
            and(eq(userKeys.userId, me.id), eq(userKeys.keyId, keyBackup.keyId), isNull(userKeys.retiredAt)),
          );
      }
      // Changing the password signs out other devices; this session stays open.
      const revoked = await tx
        .delete(sessions)
        .where(and(eq(sessions.userId, me.id), ne(sessions.id, session.session.id)))
        .returning({ id: sessions.id });
      return { user, revoked };
    });
  } catch (error) {
    if (isUsernameConflict(error)) return jsonError(t.errors.account.usernameTaken, 409, "username");
    throw error;
  }
  const { user, revoked } = result;

  const io = getIO();
  if (revoked.length > 0) io?.in(revoked.map((s) => sessionRoom(s.id))).disconnectSockets(true);
  if (user.displayName !== me.displayName || user.username !== me.username) {
    const contactIds = await getContactIds(me.id);
    io?.to([me.id, ...contactIds].map(userRoom)).emit("user:updated", user);
  }

  return NextResponse.json({ user });
}

/**
 * Permanently deletes the account: sessions, keys, memberships, sent messages and attachments.
 * Other members' messages remain; conversations left with no one and emptied groups are deleted too.
 */
export async function DELETE(request: Request) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) return unauthorized();
  const me = toPublicUser(session.user);

  const parsed = deleteAccountSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError(t.errors.enterPassword, 400, "password");

  const limitKey = `delete-account:${me.id}`;
  if (hitLimit(limitKey, 5, 15 * 60 * 1000)) {
    return jsonError(t.errors.tooManyAttempts15m, 429, "password");
  }
  if (!(await verifyAccountPassword(me.id, parsed.data.password))) {
    return jsonError(t.errors.wrongPassword, 400, "password");
  }
  resetLimit(limitKey);

  const [memberships, contactIds, files] = await Promise.all([
    db
      .select({ conversationId: conversationMembers.conversationId })
      .from(conversationMembers)
      .where(eq(conversationMembers.userId, me.id)),
    getContactIds(me.id),
    db
      .select({ id: attachments.id })
      .from(attachments)
      .where(
        or(
          eq(attachments.uploaderId, me.id),
          inArray(
            attachments.messageId,
            db.select({ id: messages.id }).from(messages).where(eq(messages.senderId, me.id)),
          ),
        ),
      ),
  ]);

  // Everything else (sessions, messages, attachments, reactions, blocks) goes with the foreign keys.
  // Groups are settled in the same transaction, so a failure cannot leave a group without an admin.
  const settled = await db.transaction(async (tx) => {
    await tx.delete(users).where(eq(users.id, me.id));
    return settleConversationsAfterLeave(
      tx,
      memberships.map((m) => m.conversationId),
    );
  });

  const io = getIO();
  io?.in(userRoom(me.id)).disconnectSockets(true);
  if (contactIds.length > 0) {
    io?.to(contactIds.map(userRoom)).emit("presence:update", { userId: me.id, online: false });
  }

  for (const result of settled) {
    if (!result.deleted) emitConversationUpdated(result.conversationId, result.memberIds);
  }
  await removeAttachmentFiles([...files.map((f) => f.id), ...settled.flatMap((r) => r.attachmentIds)]);

  logger.info("Account deleted", { userId: me.id, conversations: memberships.length, files: files.length });

  const response = NextResponse.json({ ok: true });
  for (const name of ["chat.session_token", "__Secure-chat.session_token", "chat.session_data", "__Secure-chat.session_data"]) {
    response.cookies.set(name, "", { path: "/", maxAge: 0 });
  }
  return response;
}
