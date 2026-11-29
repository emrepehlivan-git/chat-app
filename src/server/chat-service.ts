import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, ne, notExists, or, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  attachments,
  conversationMembers,
  conversations,
  hiddenMessages,
  messageReactions,
  messages,
  userBlocks,
  userKeys,
  users,
} from "@/db/schema";
import type {
  MemberRole,
  MessageEnvelope,
  Reaction,
  WireConversationSummary,
  WireMessage,
  WireMessagePage,
} from "@/lib/types";
import { recipientsCurrent } from "./recipients";
import { DELETE_FOR_EVERYONE_WINDOW_MS, EDIT_WINDOW_MS, GROUP_MEMBER_MAX } from "@/lib/validation";

const PAGE_SIZE = 40;

type MessageRow = typeof messages.$inferSelect;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
/**
 * Helpers called inside a transaction must reuse its connection. Called with the global `db`, every
 * transaction would wait for a second pooled connection; once the pool is full they all deadlock.
 */
type Executor = typeof db | Tx;

const toWireMessage = (row: MessageRow, reactions: Reaction[] = []): WireMessage => ({
  id: row.id,
  conversationId: row.conversationId,
  senderId: row.senderId,
  clientId: row.clientId,
  body: row.body,
  envelope: row.envelope,
  createdAt: row.createdAt.toISOString(),
  deletedAt: row.deletedAt?.toISOString() ?? null,
  editedAt: row.editedAt?.toISOString() ?? null,
  reactions: row.deletedAt ? [] : reactions,
});

async function reactionsFor(messageIds: number[]) {
  const byMessage = new Map<number, Reaction[]>();
  if (messageIds.length === 0) return byMessage;
  const rows = await db
    .select({ messageId: messageReactions.messageId, userId: messageReactions.userId, emoji: messageReactions.emoji })
    .from(messageReactions)
    .where(inArray(messageReactions.messageId, messageIds))
    .orderBy(asc(messageReactions.createdAt));
  for (const { messageId, ...reaction } of rows) {
    const list = byMessage.get(messageId) ?? [];
    list.push(reaction);
    byMessage.set(messageId, list);
  }
  return byMessage;
}

/** Messages hidden with "delete for me" or left behind by a conversation clear are invisible to this user. */
const visibleTo = (userId: string) =>
  and(
    notExists(
      db
        .select({ messageId: hiddenMessages.messageId })
        .from(hiddenMessages)
        .where(and(eq(hiddenMessages.messageId, messages.id), eq(hiddenMessages.userId, userId))),
    ),
    sql`${messages.id} > coalesce((
      select ${conversationMembers.clearedMessageId} from ${conversationMembers}
      where ${conversationMembers.conversationId} = ${messages.conversationId}
        and ${conversationMembers.userId} = ${userId}
    ), 0)`,
  );

/** Thrown when an attachment does not belong to the sender and conversation, or is already used. */
export class AttachmentLinkError extends Error {}

/** Thrown by saveMessage when the sender is no longer a member. */
export class NotMemberError extends Error {}

/** Thrown by saveMessage when the envelope does not match the members and keys in force. */
export class StaleRecipientsError extends Error {
  constructor(readonly memberIds: string[]) {
    super("Envelope recipients are not current.");
  }
}

export async function getMemberIds(conversationId: string, executor: Executor = db) {
  const rows = await executor
    .select({ userId: conversationMembers.userId })
    .from(conversationMembers)
    .where(eq(conversationMembers.conversationId, conversationId));
  return rows.map((r) => r.userId);
}

/** Other users sharing at least one conversation with this user. */
export async function getContactIds(userId: string) {
  const rows = await db
    .selectDistinct({ userId: conversationMembers.userId })
    .from(conversationMembers)
    .where(
      and(
        inArray(
          conversationMembers.conversationId,
          db
            .select({ id: conversationMembers.conversationId })
            .from(conversationMembers)
            .where(eq(conversationMembers.userId, userId)),
        ),
        ne(conversationMembers.userId, userId),
      ),
    );
  return rows.map((r) => r.userId);
}

/** Conversation members and their current key ids. A member without a key has keyId null. */
export async function getMemberKeys(conversationId: string, executor: Executor = db) {
  return executor
    .select({ userId: conversationMembers.userId, keyId: userKeys.keyId })
    .from(conversationMembers)
    .leftJoin(
      userKeys,
      and(eq(userKeys.userId, conversationMembers.userId), isNull(userKeys.retiredAt)),
    )
    .where(eq(conversationMembers.conversationId, conversationId));
}

/**
 * Members who can see the message, with their current keys: excludes those who joined after it, cleared
 * the conversation after it, or hid it with "delete for me". Edits are encrypted only for these people
 * and message events go only to them, so a later joiner cannot learn an older message this way.
 */
export async function getMessageAudience(conversationId: string, messageId: number) {
  return db
    .select({ userId: conversationMembers.userId, keyId: userKeys.keyId })
    .from(conversationMembers)
    .leftJoin(
      userKeys,
      and(eq(userKeys.userId, conversationMembers.userId), isNull(userKeys.retiredAt)),
    )
    .where(
      and(
        eq(conversationMembers.conversationId, conversationId),
        lt(conversationMembers.clearedMessageId, messageId),
        notExists(
          db
            .select({ messageId: hiddenMessages.messageId })
            .from(hiddenMessages)
            .where(and(eq(hiddenMessages.messageId, messageId), eq(hiddenMessages.userId, conversationMembers.userId))),
        ),
      ),
    );
}

export async function isMember(conversationId: string, userId: string, executor: Executor = db) {
  const [row] = await executor
    .select({ userId: conversationMembers.userId })
    .from(conversationMembers)
    .where(
      and(eq(conversationMembers.conversationId, conversationId), eq(conversationMembers.userId, userId)),
    )
    .limit(1);
  return Boolean(row);
}

export async function listConversations(userId: string): Promise<WireConversationSummary[]> {
  const rows = await db
    .select({
      id: conversations.id,
      type: conversations.type,
      name: conversations.name,
      lastMessageAt: conversations.lastMessageAt,
      unreadCount: sql<number>`(
        select count(*)::int from ${messages}
        where ${messages.conversationId} = ${conversations.id}
          and ${messages.id} > ${conversationMembers.lastReadMessageId}
          and ${messages.senderId} <> ${userId}
          and ${visibleTo(userId)}
      )`,
    })
    .from(conversationMembers)
    .innerJoin(conversations, eq(conversations.id, conversationMembers.conversationId))
    .where(and(eq(conversationMembers.userId, userId), isNull(conversationMembers.hiddenAt)))
    .orderBy(desc(conversations.lastMessageAt));

  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);

  const [memberRows, lastMessages] = await Promise.all([
    db
      .select({
        conversationId: conversationMembers.conversationId,
        id: users.id,
        username: users.username,
        displayName: users.displayName,
        lastReadMessageId: conversationMembers.lastReadMessageId,
        role: conversationMembers.role,
      })
      .from(conversationMembers)
      .innerJoin(users, eq(users.id, conversationMembers.userId))
      .where(inArray(conversationMembers.conversationId, ids))
      .orderBy(asc(conversationMembers.joinedAt)),
    db
      .selectDistinctOn([messages.conversationId])
      .from(messages)
      .where(and(inArray(messages.conversationId, ids), visibleTo(userId)))
      .orderBy(messages.conversationId, desc(messages.id)),
  ]);

  const lastByConversation = new Map(lastMessages.map((m) => [m.conversationId, toWireMessage(m)]));

  return rows.map((row) => ({
    id: row.id,
    type: row.type,
    name: row.name,
    lastMessageAt: row.lastMessageAt.toISOString(),
    unreadCount: row.unreadCount,
    lastMessage: lastByConversation.get(row.id) ?? null,
    members: memberRows
      .filter((m) => m.conversationId === row.id)
      .map(({ conversationId: _omit, ...member }) => member),
  }));
}

export async function listMessages(
  conversationId: string,
  userId: string,
  before?: number,
  limit = PAGE_SIZE,
): Promise<WireMessagePage> {
  const rows = await db
    .select()
    .from(messages)
    .where(
      and(
        eq(messages.conversationId, conversationId),
        before ? lt(messages.id, before) : undefined,
        visibleTo(userId),
      ),
    )
    .orderBy(desc(messages.id))
    .limit(limit + 1);

  const page = rows.length > limit ? rows.slice(0, limit) : rows;
  const reactions = await reactionsFor(page.map((row) => row.id));
  return {
    messages: page.map((row) => toWireMessage(row, reactions.get(row.id))).reverse(),
    nextCursor: rows.length > limit ? page[page.length - 1].id : null,
  };
}

/**
 * Saves a message. The membership and recipient check is repeated inside the transaction, so the caller's
 * earlier check cannot go stale; `verifyRecipients: false` exists for tests with placeholder envelopes.
 */
export async function saveMessage(
  {
    attachmentIds,
    ...input
  }: {
    conversationId: string;
    senderId: string;
    clientId: string;
    envelope: MessageEnvelope;
    attachmentIds: string[];
  },
  { verifyRecipients = true } = {},
): Promise<{ message: WireMessage; created: boolean } | null> {
  return db.transaction(async (tx) => {
    // Membership changes (addGroupMembers, removeGroupMember) lock the same row. Holding it here means the
    // member list checked below is the one in force when the message gets its id: a member added in
    // between cannot end up seeing a message that was not encrypted for them.
    await tx
      .select({ id: conversations.id })
      .from(conversations)
      .where(eq(conversations.id, input.conversationId))
      .for("update");
    if (verifyRecipients) {
      const members = await getMemberKeys(input.conversationId, tx);
      if (!members.some((m) => m.userId === input.senderId)) throw new NotMemberError();
      if (!recipientsCurrent(input.envelope, members, input.senderId)) {
        throw new StaleRecipientsError(members.map((m) => m.userId));
      }
    }

    const inserted = await tx
      .insert(messages)
      .values(input)
      .onConflictDoNothing({ target: [messages.senderId, messages.clientId] })
      .returning();

    if (inserted.length === 0) {
      // Retry with the same clientId: return the existing row.
      const [existing] = await tx
        .select()
        .from(messages)
        .where(
          and(
            eq(messages.senderId, input.senderId),
            eq(messages.clientId, input.clientId),
            eq(messages.conversationId, input.conversationId),
          ),
        )
        .limit(1);
      return existing ? { message: toWireMessage(existing), created: false } : null;
    }

    const row = inserted[0];
    if (attachmentIds.length > 0) {
      const linked = await tx
        .update(attachments)
        .set({ messageId: row.id })
        .where(
          and(
            inArray(attachments.id, attachmentIds),
            eq(attachments.uploaderId, input.senderId),
            eq(attachments.conversationId, input.conversationId),
            isNull(attachments.messageId),
          ),
        )
        .returning({ id: attachments.id });
      if (linked.length !== attachmentIds.length) throw new AttachmentLinkError();
    }
    await tx
      .update(conversations)
      .set({ lastMessageAt: row.createdAt })
      .where(eq(conversations.id, input.conversationId));
      // Like WhatsApp, a deleted conversation comes back to the list with a new message.
    await tx
      .update(conversationMembers)
      .set({ hiddenAt: null })
      .where(and(eq(conversationMembers.conversationId, input.conversationId), isNotNull(conversationMembers.hiddenAt)));
    await tx
      .update(conversationMembers)
      .set({ lastReadMessageId: sql`greatest(${conversationMembers.lastReadMessageId}, ${row.id})` })
      .where(
        and(
          eq(conversationMembers.conversationId, input.conversationId),
          eq(conversationMembers.userId, input.senderId),
        ),
      );
    return { message: toWireMessage(row), created: true };
  });
}

export type DeleteForEveryoneResult =
  | { ok: true; conversationId: string; changed: boolean; attachmentIds: string[] }
  | { ok: false; reason: "not_found" | "forbidden" | "expired" };

/** Wipes the content permanently. Returns removed attachment ids so their files are deleted too. */
export async function deleteMessageForEveryone(messageId: number, userId: string): Promise<DeleteForEveryoneResult> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(messages).where(eq(messages.id, messageId)).limit(1).for("update");
    if (!row || !(await isMember(row.conversationId, userId, tx))) return { ok: false, reason: "not_found" };
    if (row.senderId !== userId) return { ok: false, reason: "forbidden" };
    if (row.deletedAt) return { ok: true, conversationId: row.conversationId, changed: false, attachmentIds: [] };
    if (Date.now() - row.createdAt.getTime() > DELETE_FOR_EVERYONE_WINDOW_MS) {
      return { ok: false, reason: "expired" };
    }

    await tx
      .update(messages)
      .set({ body: null, envelope: null, deletedAt: new Date() })
      .where(eq(messages.id, messageId));
    await tx.delete(messageReactions).where(eq(messageReactions.messageId, messageId));
    const removed = await tx
      .delete(attachments)
      .where(eq(attachments.messageId, messageId))
      .returning({ id: attachments.id });
    return {
      ok: true,
      conversationId: row.conversationId,
      changed: true,
      attachmentIds: removed.map((a) => a.id),
    };
  });
}

/**
 * Removes the message from this user's view only. Returns null without access, including for messages from
 * before the user joined or cleared the chat. Hiding an already hidden message is a no-op that succeeds.
 */
export async function hideMessage(messageId: number, userId: string) {
  const [row] = await db
    .select({ conversationId: messages.conversationId })
    .from(messages)
    .innerJoin(
      conversationMembers,
      and(eq(conversationMembers.conversationId, messages.conversationId), eq(conversationMembers.userId, userId)),
    )
    .where(and(eq(messages.id, messageId), sql`${messages.id} > ${conversationMembers.clearedMessageId}`))
    .limit(1);
  if (!row) return null;
  await db.insert(hiddenMessages).values({ userId, messageId }).onConflictDoNothing();
  return row.conversationId;
}

/**
 * Hides the conversation's messages so far from this user only; other members are unaffected.
 * With `hide` the conversation also leaves the list ("delete chat"). Returns false for non-members.
 */
export async function clearConversation(conversationId: string, userId: string, hide: boolean) {
  const lastId = sql`coalesce((
    select max(${messages.id}) from ${messages} where ${messages.conversationId} = ${conversationId}
  ), 0)`;
  const updated = await db
    .update(conversationMembers)
    .set({
      // The read cursor stays put: deleting must not show the other side as "seen". The unread
      // counter already counts visible messages only.
      clearedMessageId: sql`greatest(${conversationMembers.clearedMessageId}, ${lastId})`,
      ...(hide ? { hiddenAt: new Date() } : {}),
    })
    .where(
      and(eq(conversationMembers.conversationId, conversationId), eq(conversationMembers.userId, userId)),
    )
    .returning({ conversationId: conversationMembers.conversationId });
  return updated.length > 0;
}

/** When someone who deleted a chat opens it again with the same person, it returns to the list empty. */
export async function unhideConversation(conversationId: string, userId: string) {
  await db
    .update(conversationMembers)
    .set({ hiddenAt: null })
    .where(
      and(eq(conversationMembers.conversationId, conversationId), eq(conversationMembers.userId, userId)),
    );
}

/** Moves the read cursor forward only, and only to a message that exists in the conversation. */
export async function markRead(conversationId: string, userId: string, messageId: number) {
  const [row] = await db
    .update(conversationMembers)
    .set({
      lastReadMessageId: sql`greatest(${conversationMembers.lastReadMessageId}, coalesce((
        select max(${messages.id}) from ${messages}
        where ${messages.conversationId} = ${conversationId} and ${messages.id} <= ${messageId}
      ), 0))`,
    })
    .where(
      and(eq(conversationMembers.conversationId, conversationId), eq(conversationMembers.userId, userId)),
    )
    .returning({ lastReadMessageId: conversationMembers.lastReadMessageId });
  return row?.lastReadMessageId ?? null;
}

/** With `allowCreate` false only an existing conversation is returned, otherwise null. */
export async function createDirectConversation(userId: string, otherUserId: string, allowCreate = true) {
  const directKey = [userId, otherUserId].sort().join(":");
  if (!allowCreate) {
    const [existing] = await db
      .select({ id: conversations.id })
      .from(conversations)
      .innerJoin(
        conversationMembers,
        and(eq(conversationMembers.conversationId, conversations.id), eq(conversationMembers.userId, userId)),
      )
      .where(eq(conversations.directKey, directKey))
      .limit(1);
    return existing ? { id: existing.id, created: false } : null;
  }
  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(conversations)
      .values({ type: "direct", directKey })
      .onConflictDoNothing({ target: conversations.directKey })
      .returning({ id: conversations.id });

    if (!created) {
      const [existing] = await tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(eq(conversations.directKey, directKey))
        .limit(1);
      return { id: existing.id, created: false };
    }

    await tx.insert(conversationMembers).values([
      { conversationId: created.id, userId },
      { conversationId: created.id, userId: otherUserId },
    ]);
    return { id: created.id, created: true };
  });
}

export async function createGroupConversation(userId: string, name: string, memberIds: string[]) {
  const allMembers = [...new Set([userId, ...memberIds])];
  return db.transaction(async (tx) => {
    const [created] = await tx
      .insert(conversations)
      .values({ type: "group", name })
      .returning({ id: conversations.id });
    // Rows inserted together would share joinedAt, and "the oldest member" (who inherits the admin role)
    // would be picked arbitrarily. Spacing them 1 ms apart keeps the creator first and the rest in the
    // order they were picked.
    const base = Date.now();
    await tx
      .insert(conversationMembers)
      .values(
        allMembers.map((id, index) => ({
          conversationId: created.id,
          userId: id,
          role: id === userId ? ("admin" as const) : ("member" as const),
          joinedAt: new Date(base + index),
        })),
      );
    return { id: created.id, memberIds: allMembers };
  });
}

// ---------------------------------------------------------------------------------------------
// Blocking

/** True if either person has blocked the other. */
export async function isBlockedBetween(a: string, b: string) {
  const [row] = await db
    .select({ blockerId: userBlocks.blockerId })
    .from(userBlocks)
    .where(
      or(
        and(eq(userBlocks.blockerId, a), eq(userBlocks.blockedId, b)),
        and(eq(userBlocks.blockerId, b), eq(userBlocks.blockedId, a)),
      ),
    )
    .limit(1);
  return Boolean(row);
}

/** People in `others` with a block in either direction with `userId`. */
export async function blockedAmong(userId: string, others: string[]) {
  if (others.length === 0) return new Set<string>();
  const rows = await db
    .select({ blockerId: userBlocks.blockerId, blockedId: userBlocks.blockedId })
    .from(userBlocks)
    .where(
      or(
        and(eq(userBlocks.blockerId, userId), inArray(userBlocks.blockedId, others)),
        and(eq(userBlocks.blockedId, userId), inArray(userBlocks.blockerId, others)),
      ),
    );
  return new Set(rows.map((r) => (r.blockerId === userId ? r.blockedId : r.blockerId)));
}

export async function listBlockedUsers(userId: string) {
  return db
    .select({ id: users.id, username: users.username, displayName: users.displayName })
    .from(userBlocks)
    .innerJoin(users, eq(users.id, userBlocks.blockedId))
    .where(eq(userBlocks.blockerId, userId))
    .orderBy(desc(userBlocks.createdAt));
}

export async function blockUser(blockerId: string, blockedId: string) {
  await db.insert(userBlocks).values({ blockerId, blockedId }).onConflictDoNothing();
}

export async function unblockUser(blockerId: string, blockedId: string) {
  await db
    .delete(userBlocks)
    .where(and(eq(userBlocks.blockerId, blockerId), eq(userBlocks.blockedId, blockedId)));
}

// ---------------------------------------------------------------------------------------------
// Conversation details and group management

export async function getConversationInfo(conversationId: string, executor: Executor = db) {
  const [row] = await executor
    .select({ id: conversations.id, type: conversations.type, name: conversations.name })
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1);
  return row ?? null;
}

export async function getMembership(conversationId: string, userId: string) {
  const [row] = await db
    .select({ role: conversationMembers.role, type: conversations.type })
    .from(conversationMembers)
    .innerJoin(conversations, eq(conversations.id, conversationMembers.conversationId))
    .where(
      and(eq(conversationMembers.conversationId, conversationId), eq(conversationMembers.userId, userId)),
    )
    .limit(1);
  return row ?? null;
}

/**
 * Makes the oldest member admin when no admin is left; deletes the group when no member is left.
 * Returns the deleted group's attachment ids so their files are removed from disk too.
 */
async function settleGroup(tx: Tx, conversationId: string) {
  const remaining = await tx
    .select({ userId: conversationMembers.userId, role: conversationMembers.role })
    .from(conversationMembers)
    .where(eq(conversationMembers.conversationId, conversationId))
    .orderBy(asc(conversationMembers.joinedAt), asc(conversationMembers.userId));

  if (remaining.length === 0) {
    const files = await tx
      .select({ id: attachments.id })
      .from(attachments)
      .where(eq(attachments.conversationId, conversationId));
    await tx.delete(conversations).where(eq(conversations.id, conversationId));
    return { deleted: true, attachmentIds: files.map((f) => f.id), memberIds: [] as string[] };
  }
  if (!remaining.some((m) => m.role === "admin")) {
    await tx
      .update(conversationMembers)
      .set({ role: "admin" })
      .where(
        and(
          eq(conversationMembers.conversationId, conversationId),
          eq(conversationMembers.userId, remaining[0].userId),
        ),
      );
  }
  return { deleted: false, attachmentIds: [] as string[], memberIds: remaining.map((m) => m.userId) };
}

export async function renameGroup(conversationId: string, name: string) {
  await db.update(conversations).set({ name }).where(eq(conversations.id, conversationId));
}

export class GroupFullError extends Error {}

/**
 * New members do not see older messages: those were not encrypted for them, and as in WhatsApp the
 * history before they joined is hidden from them. Returns the ids that were added.
 */
export async function addGroupMembers(conversationId: string, userIds: string[]) {
  return db.transaction(async (tx) => {
    // Two concurrent additions must not exceed the limit together.
    await tx.select({ id: conversations.id }).from(conversations).where(eq(conversations.id, conversationId)).for("update");
    const current = await tx
      .select({ userId: conversationMembers.userId })
      .from(conversationMembers)
      .where(eq(conversationMembers.conversationId, conversationId));
    const existing = new Set(current.map((m) => m.userId));
    const fresh = userIds.filter((id) => !existing.has(id));
    if (fresh.length === 0) return [];
    if (existing.size + fresh.length > GROUP_MEMBER_MAX) throw new GroupFullError();

    const [{ lastId }] = await tx
      .select({ lastId: sql<number>`coalesce(max(${messages.id}), 0)::bigint` })
      .from(messages)
      .where(eq(messages.conversationId, conversationId));
    await tx.insert(conversationMembers).values(
      fresh.map((userId) => ({
        conversationId,
        userId,
        role: "member" as const,
        clearedMessageId: Number(lastId),
        lastReadMessageId: Number(lastId),
      })),
    );
    return fresh;
  });
}

/** Removes a member from the group (or the member leaves). */
export async function removeGroupMember(conversationId: string, userId: string) {
  return db.transaction(async (tx) => {
    await tx.select({ id: conversations.id }).from(conversations).where(eq(conversations.id, conversationId)).for("update");
    const removed = await tx
      .delete(conversationMembers)
      .where(
        and(eq(conversationMembers.conversationId, conversationId), eq(conversationMembers.userId, userId)),
      )
      .returning({ userId: conversationMembers.userId });
    if (removed.length === 0) return null;
    // Unsent uploads of the leaving member must not stay in this conversation.
    const unsent = await tx
      .delete(attachments)
      .where(
        and(
          eq(attachments.conversationId, conversationId),
          eq(attachments.uploaderId, userId),
          isNull(attachments.messageId),
        ),
      )
      .returning({ id: attachments.id });
    const settled = await settleGroup(tx, conversationId);
    return { ...settled, attachmentIds: [...settled.attachmentIds, ...unsent.map((a) => a.id)] };
  });
}

/** The last admin cannot be demoted; a group must never be left without an admin. */
export async function setMemberRole(conversationId: string, userId: string, role: MemberRole) {
  return db.transaction(async (tx) => {
    await tx.select({ id: conversations.id }).from(conversations).where(eq(conversations.id, conversationId)).for("update");
    if (role === "member") {
      const admins = await tx
        .select({ userId: conversationMembers.userId })
        .from(conversationMembers)
        .where(and(eq(conversationMembers.conversationId, conversationId), eq(conversationMembers.role, "admin")));
      if (admins.length === 1 && admins[0].userId === userId) return "last_admin" as const;
    }
    const updated = await tx
      .update(conversationMembers)
      .set({ role })
      .where(
        and(eq(conversationMembers.conversationId, conversationId), eq(conversationMembers.userId, userId)),
      )
      .returning({ userId: conversationMembers.userId });
    return updated.length > 0 ? ("ok" as const) : ("not_found" as const);
  });
}

/** After an account deletion, settles the person's groups (assigns an admin, deletes empty ones). Runs in the deletion's transaction. */
export async function settleConversationsAfterLeave(tx: Tx, conversationIds: string[]) {
  const results: { conversationId: string; deleted: boolean; memberIds: string[]; attachmentIds: string[] }[] = [];
  for (const conversationId of conversationIds) {
    const info = await getConversationInfo(conversationId, tx);
    if (!info) continue;
    if (info.type === "group") {
      results.push({ conversationId, ...(await settleGroup(tx, conversationId)) });
    } else {
      const memberIds = await getMemberIds(conversationId, tx);
      if (memberIds.length === 0) {
        const files = await tx
          .select({ id: attachments.id })
          .from(attachments)
          .where(eq(attachments.conversationId, conversationId));
        await tx.delete(conversations).where(eq(conversations.id, conversationId));
        results.push({ conversationId, deleted: true, memberIds, attachmentIds: files.map((f) => f.id) });
      } else {
        results.push({ conversationId, deleted: false, memberIds, attachmentIds: [] });
      }
    }
  }
  return results;
}

// ---------------------------------------------------------------------------------------------
// Edits and reactions

export type EditResult =
  | { ok: true; message: WireMessage }
  | { ok: false; reason: "not_found" | "forbidden" | "expired" | "deleted" };

/** Only the sender may edit, within the window and only an encrypted message; the new envelope replaces the old. */
export async function editMessage(messageId: number, userId: string, envelope: MessageEnvelope): Promise<EditResult> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(messages).where(eq(messages.id, messageId)).limit(1).for("update");
    if (!row || !(await isMember(row.conversationId, userId, tx))) return { ok: false, reason: "not_found" };
    if (row.senderId !== userId) return { ok: false, reason: "forbidden" };
    if (row.deletedAt || !row.envelope) return { ok: false, reason: "deleted" };
    if (Date.now() - row.createdAt.getTime() > EDIT_WINDOW_MS) return { ok: false, reason: "expired" };

    const [updated] = await tx
      .update(messages)
      .set({ envelope, editedAt: new Date() })
      .where(eq(messages.id, messageId))
      .returning();
    const reactions = await tx
      .select({ userId: messageReactions.userId, emoji: messageReactions.emoji })
      .from(messageReactions)
      .where(eq(messageReactions.messageId, messageId))
      .orderBy(asc(messageReactions.createdAt));
    return { ok: true, message: toWireMessage(updated, reactions) };
  });
}

export async function getMessageMeta(messageId: number) {
  const [row] = await db
    .select({ conversationId: messages.conversationId, senderId: messages.senderId, deletedAt: messages.deletedAt })
    .from(messages)
    .where(eq(messages.id, messageId))
    .limit(1);
  return row ?? null;
}

export type ReactionResult = { ok: true; conversationId: string } | { ok: false; reason: "not_found" | "blocked" };

/**
 * Sets, changes or (with emoji null) removes a reaction. In a direct conversation with a block in either
 * direction (or with a deleted account) a new reaction is refused; removing one is still allowed.
 */
export async function setReaction(messageId: number, userId: string, emoji: string | null): Promise<ReactionResult> {
  const meta = await getMessageMeta(messageId);
  if (!meta || meta.deletedAt || !(await isMember(meta.conversationId, userId))) return { ok: false, reason: "not_found" };
  // Hidden or cleared messages cannot be reacted to.
  const [visible] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.id, messageId), visibleTo(userId)))
    .limit(1);
  if (!visible) return { ok: false, reason: "not_found" };

  if (emoji !== null) {
    const info = await getConversationInfo(meta.conversationId);
    if (info?.type === "direct") {
      const others = (await getMemberIds(meta.conversationId)).filter((id) => id !== userId);
      if (others.length === 0 || (await blockedAmong(userId, others)).size > 0) return { ok: false, reason: "blocked" };
    }
  }

  if (emoji === null) {
    await db
      .delete(messageReactions)
      .where(and(eq(messageReactions.messageId, messageId), eq(messageReactions.userId, userId)));
  } else {
    await db
      .insert(messageReactions)
      .values({ messageId, userId, emoji })
      .onConflictDoUpdate({
        target: [messageReactions.messageId, messageReactions.userId],
        set: { emoji, createdAt: new Date() },
      });
  }
  return { ok: true, conversationId: meta.conversationId };
}

// ---------------------------------------------------------------------------------------------
// Attachments

/**
 * The attachment's size if this user may download it: an unsent upload only by its uploader, a sent one
 * only by members who can see its message (not later joiners, not after "clear chat" or "delete for me").
 */
export async function readableAttachmentSize(attachmentId: string, userId: string) {
  const [row] = await db
    .select({ sizeBytes: attachments.sizeBytes })
    .from(attachments)
    .innerJoin(
      conversationMembers,
      and(eq(conversationMembers.conversationId, attachments.conversationId), eq(conversationMembers.userId, userId)),
    )
    .leftJoin(messages, eq(messages.id, attachments.messageId))
    .where(
      and(
        eq(attachments.id, attachmentId),
        or(
          and(isNull(attachments.messageId), eq(attachments.uploaderId, userId)),
          and(isNotNull(attachments.messageId), visibleTo(userId)),
        ),
      ),
    )
    .limit(1);
  return row?.sizeBytes ?? null;
}
