import { sql } from "drizzle-orm";
import type { KeyBackup, MessageEnvelope } from "@/lib/types";
import {
  bigint,
  bigserial,
  boolean,
  check,
  index,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// users, sessions, accounts ve verifications tablolarını Better Auth yönetir (src/lib/better-auth.ts).
export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  username: text("username").notNull().unique(),
  displayUsername: text("display_username"),
  displayName: text("display_name").notNull(),
  // Better Auth e-postayı zorunlu tutar; uygulama kullanmaz, kullanıcı adından üretilir.
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    token: text("token").notNull().unique(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const accounts = pgTable(
  "accounts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("accounts_user_idx").on(t.userId)],
);

export const verifications = pgTable(
  "verifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("verifications_identifier_idx").on(t.identifier)],
);

export const conversationType = pgEnum("conversation_type", ["direct", "group"]);
export const memberRole = pgEnum("member_role", ["admin", "member"]);

export const conversations = pgTable("conversations", {
  id: uuid("id").primaryKey().defaultRandom(),
  type: conversationType("type").notNull(),
  name: text("name"),
  // Sıralı iki kullanıcı kimliği; aynı iki kişi arasında ikinci bir sohbet açılmasını engeller.
  directKey: text("direct_key").unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastMessageAt: timestamp("last_message_at", { withTimezone: true }).notNull().defaultNow(),
});

export const conversationMembers = pgTable(
  "conversation_members",
  {
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    lastReadMessageId: bigint("last_read_message_id", { mode: "number" }).notNull().default(0),
    // "Sohbeti temizle/sil": bu kimliğe kadarki mesajlar yalnızca bu üyeden gizlenir.
    clearedMessageId: bigint("cleared_message_id", { mode: "number" }).notNull().default(0),
    // "Sohbeti sil": sohbet bu üyenin listesinden kalkar; yeni mesaj gelince geri döner.
    hiddenAt: timestamp("hidden_at", { withTimezone: true }),
    // Yalnızca gruplarda anlamlıdır: yönetici üye ekler, çıkarır, grubu yeniden adlandırır.
    role: memberRole("role").notNull().default("member"),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.conversationId, t.userId] }),
    index("conversation_members_user_idx").on(t.userId),
  ],
);

export const messages = pgTable(
  "messages",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    senderId: uuid("sender_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // İstemcinin ürettiği kimlik; yeniden denenen gönderimlerin çift kayıt oluşturmasını önler.
    clientId: uuid("client_id").notNull(),
    // Şifreleme gelmeden önceki mesajlar düz metindir (body); yeni mesajlarda yalnızca envelope dolar.
    body: text("body"),
    envelope: jsonb("envelope").$type<MessageEnvelope>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // Herkesten silinen mesajın içeriği kalıcı olarak temizlenir; satır "silindi" göstergesi için kalır.
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    // Son düzenleme zamanı. "Düzenlendi" etiketi imzalı içerikten gelir; bu sütun yalnızca sıralama ve süre içindir.
    editedAt: timestamp("edited_at", { withTimezone: true }),
  },
  (t) => [
    index("messages_conversation_idx").on(t.conversationId, t.id.desc()),
    uniqueIndex("messages_sender_client_idx").on(t.senderId, t.clientId),
    // Hesap silinirken gönderilen mesajlar bu indeksle bulunur.
    index("messages_sender_idx").on(t.senderId),
    check(
      "messages_content",
      sql`(${t.deletedAt} is not null and ${t.envelope} is null and ${t.body} is null) or (${t.deletedAt} is null and ((${t.envelope} is not null and ${t.body} is null) or (${t.envelope} is null and char_length(${t.body}) between 1 and 4000)))`,
    ),
  ],
);

// "Benden sil": mesaj yalnızca bu kullanıcının görünümünden kalkar.
export const hiddenMessages = pgTable(
  "hidden_messages",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    messageId: bigint("message_id", { mode: "number" })
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.messageId] }), index("hidden_messages_message_idx").on(t.messageId)],
);

// Şifreli dosya diskte durur; adı, türü ve anahtarı yalnızca şifreli mesajın içindedir.
export const attachments = pgTable(
  "attachments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    conversationId: uuid("conversation_id")
      .notNull()
      .references(() => conversations.id, { onDelete: "cascade" }),
    uploaderId: uuid("uploader_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // Mesaj gönderilene kadar boştur; boş kalanlar süre dolunca temizlenir.
    messageId: bigint("message_id", { mode: "number" }).references(() => messages.id, { onDelete: "cascade" }),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("attachments_message_idx").on(t.messageId),
    // Sohbet veya grup silinirken ekler bu indeksle bulunur.
    index("attachments_conversation_idx").on(t.conversationId),
    index("attachments_unlinked_idx").on(t.uploaderId, t.createdAt).where(sql`${t.messageId} is null`),
  ],
);

// Yalnızca açık anahtarlar ve hesap şifresinden türetilen anahtarla şifrelenmiş yedek.
export const userKeys = pgTable(
  "user_keys",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    keyId: text("key_id").notNull(),
    encryptionKey: text("encryption_key").notNull(),
    signingKey: text("signing_key").notNull(),
    backup: jsonb("backup").$type<KeyBackup>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // Sıfırlanan anahtar silinmez: eski mesajların imzası hâlâ onunla doğrulanır.
    retiredAt: timestamp("retired_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.keyId] }),
    uniqueIndex("user_keys_current_idx").on(t.userId).where(sql`${t.retiredAt} is null`),
  ],
);

// Tepkiler sabit bir emoji kümesindendir ve şifrelenmez: sunucu kimin hangi mesaja hangi tepkiyi verdiğini görür.
export const messageReactions = pgTable(
  "message_reactions",
  {
    messageId: bigint("message_id", { mode: "number" })
      .notNull()
      .references(() => messages.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    emoji: text("emoji").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  // Kişi başına tek tepki; yenisi eskisinin yerine geçer.
  (t) => [primaryKey({ columns: [t.messageId, t.userId] }), index("message_reactions_user_idx").on(t.userId)],
);

// Engelleme tek yönlüdür ama etkisi iki yönlüdür: taraflar birbirine yazamaz ve birbirini gruba ekleyemez.
export const userBlocks = pgTable(
  "user_blocks",
  {
    blockerId: uuid("blocker_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    blockedId: uuid("blocked_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.blockerId, t.blockedId] }),
    index("user_blocks_blocked_idx").on(t.blockedId),
    check("user_blocks_not_self", sql`${t.blockerId} <> ${t.blockedId}`),
  ],
);

export const reportReason = pgEnum("report_reason", ["spam", "harassment", "inappropriate", "impersonation", "other"]);

// Mesajlar şifreli olduğu için sunucu kanıtı kendisi göremez; şikâyet eden isterse son mesajları
// kendi cihazında çözüp ekler (evidence). Raporlar yönetici tarafından veritabanından incelenir.
export const userReports = pgTable(
  "user_reports",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    reporterId: uuid("reporter_id").references(() => users.id, { onDelete: "set null" }),
    reportedId: uuid("reported_id").references(() => users.id, { onDelete: "set null" }),
    conversationId: uuid("conversation_id").references(() => conversations.id, { onDelete: "set null" }),
    reason: reportReason("reason").notNull(),
    note: text("note"),
    evidence: jsonb("evidence").$type<{ messageId: number; senderId: string; text: string; createdAt: string }[]>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [index("user_reports_reported_idx").on(t.reportedId, t.createdAt)],
);

// Web Push abonelikleri. Bildirimde mesaj içeriği yoktur; yalnızca kimden geldiği yazar.
// Abonelik oturuma bağlıdır: çıkış yapılan veya uzaktan kapatılan cihaz bildirim almaz.
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("push_subscriptions_user_idx").on(t.userId)],
);
