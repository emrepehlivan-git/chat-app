import { sql } from "drizzle-orm";
import type { KeyBackup, MessageEnvelope, RecoveryBackup } from "@/lib/types";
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

// Better Auth manages the users, sessions, accounts and verifications tables (src/lib/better-auth.ts).
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    username: text("username").notNull().unique(),
    displayUsername: text("display_username"),
    displayName: text("display_name").notNull(),
    // Better Auth requires an email; the app never uses it and derives it from the username.
    email: text("email").notNull().unique(),
    emailVerified: boolean("email_verified").notNull().default(false),
    image: text("image"),
    // Moderators: may open /admin and act on reports. Granted with `npm run admin:grant -- <username>`.
    isAdmin: boolean("is_admin").notNull().default(false),
    // A banned account cannot sign in; its sessions are revoked when the ban is applied.
    bannedAt: timestamp("banned_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  // User search matches anywhere in the name (ILIKE '%q%'); a btree index cannot serve that, a trigram one can.
  (t) => [
    index("users_username_trgm_idx").using("gin", sql`${t.username} gin_trgm_ops`),
    index("users_display_name_trgm_idx").using("gin", sql`${t.displayName} gin_trgm_ops`),
  ],
);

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
  // The two user ids, sorted; prevents a second conversation between the same two people.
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
    // "Clear/delete chat": messages up to this id are hidden from this member only.
    clearedMessageId: bigint("cleared_message_id", { mode: "number" }).notNull().default(0),
    // "Delete chat": the conversation leaves this member's list; it returns when a new message arrives.
    hiddenAt: timestamp("hidden_at", { withTimezone: true }),
    // Only meaningful in groups: admins add and remove members and rename the group.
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
    // Client-generated id; keeps retried sends from creating duplicates.
    clientId: uuid("client_id").notNull(),
    // Messages from before encryption are plain text (body); newer ones only fill envelope.
    body: text("body"),
    envelope: jsonb("envelope").$type<MessageEnvelope>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // A message deleted for everyone has its content wiped for good; the row stays for the "deleted" marker.
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    // Last edit time. The "edited" label comes from the signed content; this column is only for ordering and the time window.
    editedAt: timestamp("edited_at", { withTimezone: true }),
  },
  (t) => [
    index("messages_conversation_idx").on(t.conversationId, t.id.desc()),
    uniqueIndex("messages_sender_client_idx").on(t.senderId, t.clientId),
    // Used to find a user's sent messages when their account is deleted.
    index("messages_sender_idx").on(t.senderId),
    check(
      "messages_content",
      sql`(${t.deletedAt} is not null and ${t.envelope} is null and ${t.body} is null) or (${t.deletedAt} is null and ((${t.envelope} is not null and ${t.body} is null) or (${t.envelope} is null and char_length(${t.body}) between 1 and 4000)))`,
    ),
  ],
);

// "Delete for me": the message leaves this user's view only.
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

// The encrypted file sits on disk; its name, type and key exist only inside the encrypted message.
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
    // Empty until the message is sent; rows left empty are purged after a while.
    messageId: bigint("message_id", { mode: "number" }).references(() => messages.id, { onDelete: "cascade" }),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("attachments_message_idx").on(t.messageId),
    // Used to find attachments when a conversation or group is deleted.
    index("attachments_conversation_idx").on(t.conversationId),
    index("attachments_unlinked_idx").on(t.uploaderId, t.createdAt).where(sql`${t.messageId} is null`),
  ],
);

// Only public keys, plus a backup encrypted with a key derived from the account password.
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
    // A reset key is not deleted: older messages' signatures are still verified with it.
    retiredAt: timestamp("retired_at", { withTimezone: true }),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.keyId] }),
    uniqueIndex("user_keys_current_idx").on(t.userId).where(sql`${t.retiredAt} is null`),
  ],
);

// Reactions come from a fixed emoji set and are not encrypted: the server sees who reacted how to which message.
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
  // One reaction per person; a new one replaces the old.
  (t) => [primaryKey({ columns: [t.messageId, t.userId] }), index("message_reactions_user_idx").on(t.userId)],
);

// A block is one-directional but works both ways: neither side can message the other or add them to a group.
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

// Messages are encrypted, so the server cannot see evidence itself; the reporter may decrypt recent messages
// on their own device and attach them (evidence). Reports are reviewed by an admin from the database.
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
    resolvedById: uuid("resolved_by_id").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => [
    index("user_reports_reported_idx").on(t.reportedId, t.createdAt),
    // The admin list shows open reports first, newest first.
    index("user_reports_open_idx").on(t.createdAt.desc()).where(sql`${t.resolvedAt} is null`),
  ],
);

// Web Push subscriptions. Notifications carry no message content, only who it is from.
// A subscription is tied to a session: a signed-out or remotely revoked device gets no notifications.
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

// A recovery code resets a forgotten password and reopens the encryption key. The code never reaches the
// server: the browser derives a verifier (stored here hashed) and a separate key that seals a copy of the
// private keys (backup). The backup belongs to one key; when the key changes it is dropped.
export const recoveryCodes = pgTable("recovery_codes", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  verifierHash: text("verifier_hash").notNull(),
  keyId: text("key_id"),
  backup: jsonb("backup").$type<RecoveryBackup>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
