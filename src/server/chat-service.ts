import { and, desc, eq, inArray, isNotNull, isNull, lt, ne, notExists, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  attachments,
  conversationMembers,
  conversations,
  hiddenMessages,
  messages,
  userKeys,
  users,
} from "@/db/schema";
import type { MessageEnvelope, WireConversationSummary, WireMessage, WireMessagePage } from "@/lib/types";
import { DELETE_FOR_EVERYONE_WINDOW_MS } from "@/lib/validation";

const PAGE_SIZE = 40;

type MessageRow = typeof messages.$inferSelect;

const toWireMessage = (row: MessageRow): WireMessage => ({
  id: row.id,
  conversationId: row.conversationId,
  senderId: row.senderId,
  clientId: row.clientId,
  body: row.body,
  envelope: row.envelope,
  createdAt: row.createdAt.toISOString(),
  deletedAt: row.deletedAt?.toISOString() ?? null,
});

/** "Benden sil" ile gizlenen ve sohbet temizlenirken kalan mesajlar bu kullanıcıya görünmez. */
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

/** Bildirilen ekler gönderene ve bu sohbete ait değilse veya başka mesajda kullanıldıysa fırlatılır. */
export class AttachmentLinkError extends Error {}

export async function getMemberIds(conversationId: string) {
  const rows = await db
    .select({ userId: conversationMembers.userId })
    .from(conversationMembers)
    .where(eq(conversationMembers.conversationId, conversationId));
  return rows.map((r) => r.userId);
}

/** Kullanıcıyla en az bir sohbeti paylaşan diğer kullanıcılar. */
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

/** Sohbet üyeleri ve güncel anahtar kimlikleri. Anahtarı olmayan üyede keyId null olur. */
export async function getMemberKeys(conversationId: string) {
  return db
    .select({ userId: conversationMembers.userId, keyId: userKeys.keyId })
    .from(conversationMembers)
    .leftJoin(
      userKeys,
      and(eq(userKeys.userId, conversationMembers.userId), isNull(userKeys.retiredAt)),
    )
    .where(eq(conversationMembers.conversationId, conversationId));
}

export async function isMember(conversationId: string, userId: string) {
  const [row] = await db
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
      })
      .from(conversationMembers)
      .innerJoin(users, eq(users.id, conversationMembers.userId))
      .where(inArray(conversationMembers.conversationId, ids)),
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
  return {
    messages: page.map(toWireMessage).reverse(),
    nextCursor: rows.length > limit ? page[page.length - 1].id : null,
  };
}

export async function saveMessage({
  attachmentIds,
  ...input
}: {
  conversationId: string;
  senderId: string;
  clientId: string;
  envelope: MessageEnvelope;
  attachmentIds: string[];
}): Promise<{ message: WireMessage; created: boolean } | null> {
  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(messages)
      .values(input)
      .onConflictDoNothing({ target: [messages.senderId, messages.clientId] })
      .returning();

    if (inserted.length === 0) {
      // Aynı clientId ile yeniden deneme: mevcut kaydı döndür.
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
    // Silinen sohbet, WhatsApp'taki gibi yeni mesajla listeye geri döner.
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

/** İçeriği kalıcı olarak temizler. Silinen eklerin kimlikleri, dosyaları diskten de kalksın diye döner. */
export async function deleteMessageForEveryone(messageId: number, userId: string): Promise<DeleteForEveryoneResult> {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(messages).where(eq(messages.id, messageId)).limit(1).for("update");
    if (!row || !(await isMember(row.conversationId, userId))) return { ok: false, reason: "not_found" };
    if (row.senderId !== userId) return { ok: false, reason: "forbidden" };
    if (row.deletedAt) return { ok: true, conversationId: row.conversationId, changed: false, attachmentIds: [] };
    if (Date.now() - row.createdAt.getTime() > DELETE_FOR_EVERYONE_WINDOW_MS) {
      return { ok: false, reason: "expired" };
    }

    await tx
      .update(messages)
      .set({ body: null, envelope: null, deletedAt: new Date() })
      .where(eq(messages.id, messageId));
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

/** Mesajı yalnızca bu kullanıcının görünümünden kaldırır. Erişimi yoksa null döner. */
export async function hideMessage(messageId: number, userId: string) {
  const [row] = await db
    .select({ conversationId: messages.conversationId })
    .from(messages)
    .where(eq(messages.id, messageId))
    .limit(1);
  if (!row || !(await isMember(row.conversationId, userId))) return null;
  await db.insert(hiddenMessages).values({ userId, messageId }).onConflictDoNothing();
  return row.conversationId;
}

/**
 * Sohbetin şu ana kadarki mesajlarını yalnızca bu kullanıcıdan gizler; diğer üyeler etkilenmez.
 * `hide` ile sohbet listeden de kalkar ("Sohbeti sil"). Üye değilse false döner.
 */
export async function clearConversation(conversationId: string, userId: string, hide: boolean) {
  const lastId = sql`coalesce((
    select max(${messages.id}) from ${messages} where ${messages.conversationId} = ${conversationId}
  ), 0)`;
  const updated = await db
    .update(conversationMembers)
    .set({
      // Okuma imleci değişmez: silmek karşı tarafa "görüldü" göstermesin. Okunmamış sayacı
      // zaten yalnızca görünen mesajları sayar.
      clearedMessageId: sql`greatest(${conversationMembers.clearedMessageId}, ${lastId})`,
      ...(hide ? { hiddenAt: new Date() } : {}),
    })
    .where(
      and(eq(conversationMembers.conversationId, conversationId), eq(conversationMembers.userId, userId)),
    )
    .returning({ conversationId: conversationMembers.conversationId });
  return updated.length > 0;
}

/** Sohbeti silen kişi aynı kişiyle yeniden sohbet açınca boş sohbet listesine geri gelir. */
export async function unhideConversation(conversationId: string, userId: string) {
  await db
    .update(conversationMembers)
    .set({ hiddenAt: null })
    .where(
      and(eq(conversationMembers.conversationId, conversationId), eq(conversationMembers.userId, userId)),
    );
}

/** Okuma imlecini yalnızca ileri ve yalnızca sohbette gerçekten var olan bir mesaja taşır. */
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

export async function createDirectConversation(userId: string, otherUserId: string) {
  const directKey = [userId, otherUserId].sort().join(":");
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
    await tx
      .insert(conversationMembers)
      .values(allMembers.map((id) => ({ conversationId: created.id, userId: id })));
    return { id: created.id, memberIds: allMembers };
  });
}
