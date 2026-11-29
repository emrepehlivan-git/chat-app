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
import { DELETE_FOR_EVERYONE_WINDOW_MS, EDIT_WINDOW_MS, GROUP_MEMBER_MAX } from "@/lib/validation";

const PAGE_SIZE = 40;

type MessageRow = typeof messages.$inferSelect;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
/**
 * Transaction içinden çağrılan yardımcılar aynı bağlantıyı kullanmalı. Global `db` ile çağrılırsa her
 * transaction havuzdan ikinci bir bağlantı bekler; havuz dolunca hepsi birbirini bekleyip kilitlenir.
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

export async function getMemberIds(conversationId: string, executor: Executor = db) {
  const rows = await executor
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

/**
 * Mesajı görebilen üyeler ve güncel anahtarları: mesajdan sonra katılanlar, sohbeti o mesajdan sonra
 * temizleyenler ve mesajı "benden sil" ile gizleyenler hariç. Düzenleme yalnızca bunlara şifrelenir ve
 * mesajla ilgili olaylar yalnızca bunlara gider; sonradan katılan biri eski bir mesajı böyle öğrenemesin.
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

/** `allowCreate` false ise yalnızca mevcut sohbet döner, yoksa null. */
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
    await tx
      .insert(conversationMembers)
      .values(
        allMembers.map((id) => ({
          conversationId: created.id,
          userId: id,
          role: id === userId ? ("admin" as const) : ("member" as const),
        })),
      );
    return { id: created.id, memberIds: allMembers };
  });
}

// ---------------------------------------------------------------------------------------------
// Engelleme

/** İki kişiden biri diğerini engellediyse true. */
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

/** `userId` ile `others` arasında herhangi bir yönde engel olan kişiler. */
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
// Sohbet bilgisi ve grup yönetimi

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
 * Grupta yönetici kalmadıysa en eski üyeyi yönetici yapar; üye kalmadıysa grubu siler.
 * Silinen grubun ek dosyalarının kimlikleri, diskten de kalksın diye döner.
 */
async function settleGroup(tx: Tx, conversationId: string) {
  const remaining = await tx
    .select({ userId: conversationMembers.userId, role: conversationMembers.role })
    .from(conversationMembers)
    .where(eq(conversationMembers.conversationId, conversationId))
    .orderBy(asc(conversationMembers.joinedAt));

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
 * Yeni üyeler eski mesajları görmez: eski mesajlar onlara şifrelenmedi, ayrıca WhatsApp'taki gibi
 * katıldıkları andan önceki geçmiş onlardan gizlenir. Eklenen kimlikleri döndürür.
 */
export async function addGroupMembers(conversationId: string, userIds: string[]) {
  return db.transaction(async (tx) => {
    // Aynı anda iki ekleme sınırı birlikte aşmasın.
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

/** Üyeyi gruptan çıkarır (veya üye kendisi ayrılır). */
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
    // Ayrılan kişinin gönderilmemiş yüklemeleri bu sohbette kalmasın.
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

/** Son yöneticinin yetkisi alınamaz; grup yöneticisiz kalmasın. */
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

/** Hesap silinince kişinin üyesi olduğu grupları toparlar (yönetici atar, boşsa siler). Silmeyle aynı transaction'da çalışır. */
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
// Düzenleme ve tepkiler

export type EditResult =
  | { ok: true; message: WireMessage }
  | { ok: false; reason: "not_found" | "forbidden" | "expired" | "deleted" };

/** Yalnızca gönderen, süre içinde ve şifreli bir mesajı düzenleyebilir; yeni zarf eskisinin yerine geçer. */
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

/** Tepkiyi koyar, değiştirir veya (emoji null) kaldırır. Mesaja erişim yoksa null döner. */
export async function setReaction(messageId: number, userId: string, emoji: string | null) {
  const meta = await getMessageMeta(messageId);
  if (!meta || meta.deletedAt || !(await isMember(meta.conversationId, userId))) return null;
  // Gizlenmiş veya temizlenmiş mesaja tepki verilemesin.
  const [visible] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.id, messageId), visibleTo(userId)))
    .limit(1);
  if (!visible) return null;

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
  return meta.conversationId;
}
