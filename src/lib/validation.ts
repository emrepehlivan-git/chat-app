import { z } from "zod";
import { t } from "./i18n";

export const MESSAGE_MAX_LENGTH = 4000;

/** In-conversation search runs in the browser; at most this many messages are decrypted and scanned. */
export const SEARCH_SCAN_LIMIT = 2000;

export const MESSAGE_PAGE_MAX = 200;

export const ATTACHMENT_MAX_BYTES = 50 * 1024 * 1024;
export const ATTACHMENTS_PER_MESSAGE = 10;
/** AES-GCM appends a 16-byte authentication tag to every file. */
export const ATTACHMENT_TAG_BYTES = 16;
export const ATTACHMENT_NAME_MAX = 200;
export const FORWARD_TARGET_MAX = 5;
export const DELETE_FOR_EVERYONE_WINDOW_MS = 48 * 60 * 60 * 1000;
export const SOCKET_MAX_BYTES = 128 * 1024;
/** A message can be edited for this long after it was sent. */
export const EDIT_WINDOW_MS = 15 * 60 * 1000;
export const REPLY_PREVIEW_MAX = 200;
export const REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"] as const;
export const REPORT_EVIDENCE_MAX = 10;

/** Maximum members of a group, including the creator. */
export const GROUP_MEMBER_MAX = 100;
// Content is JSON: the worst-case escaped form of 4000 characters plus 10 attachments' details, base64, fits here.
export const CIPHERTEXT_MAX = 48_000;

const base64 = (max: number) =>
  z.string().min(1).max(max).regex(/^[A-Za-z0-9+/]+={0,2}$/);
const base64Url = (max: number) =>
  z.string().min(1).max(max).regex(/^[A-Za-z0-9_-]+={0,2}$/);
const keyIdSchema = base64(64);
const publicKeySchema = base64(100);

const keyBackupSchema = z.object({
  v: z.literal(2),
  iterations: z.number().int().min(100_000).max(10_000_000),
  salt: base64(64),
  iv: base64(32),
  ciphertext: base64(2000),
});

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_]{3,24}$/, t.validation.username);

export const passwordSchema = z
  .string()
  .min(8, t.validation.passwordMin)
  .max(128, t.validation.passwordMax);

export const displayNameSchema = z
  .string()
  .trim()
  .min(1, t.validation.displayNameRequired)
  .max(48, t.validation.displayNameMax);

export const credentialsSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
});

export const registerSchema = credentialsSchema.extend({
  displayName: displayNameSchema,
});

export const updateProfileSchema = z
  .object({
    displayName: displayNameSchema,
    username: usernameSchema,
    currentPassword: z.string().max(128).optional(),
    newPassword: passwordSchema.optional(),
    /** When the password changes, the key backup arrives re-encrypted with the new password. */
    keyBackup: z.object({ keyId: keyIdSchema, backup: keyBackupSchema }).optional(),
  })
  .superRefine(({ currentPassword, newPassword }, ctx) => {
    if (!newPassword) return;
    if (!currentPassword) {
      ctx.addIssue({ code: "custom", path: ["currentPassword"], message: t.validation.currentPasswordRequired });
    } else if (currentPassword === newPassword) {
      ctx.addIssue({ code: "custom", path: ["newPassword"], message: t.validation.newPasswordSame });
    }
  });

export const loginSchema = z.object({
  username: z.string().trim().toLowerCase().min(1).max(64),
  password: z.string().min(1).max(128),
});

export const createConversationSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("direct"), userId: z.uuid() }),
  z.object({
    type: z.literal("group"),
    name: z.string().trim().min(1, t.validation.groupNameRequired).max(64, t.validation.groupNameMax),
    memberIds: z.array(z.uuid()).min(2, t.validation.groupMembersMin).max(GROUP_MEMBER_MAX - 1),
  }),
]);

export const groupNameSchema = z
  .string()
  .trim()
  .min(1, t.validation.groupNameRequired)
  .max(64, t.validation.groupNameMax);

export const renameGroupSchema = z.object({ name: groupNameSchema });

export const addMembersSchema = z.object({
  userIds: z.array(z.uuid()).min(1, t.validation.pickAtLeastOne).max(GROUP_MEMBER_MAX - 1),
});

export const memberRoleSchema = z.object({ role: z.enum(["admin", "member"]) });

export const reportSchema = z.object({
  userId: z.uuid(),
  conversationId: z.uuid().optional(),
  reason: z.enum(["spam", "harassment", "inappropriate", "impersonation", "other"]),
  note: z.string().trim().max(1000).optional(),
  /** Optionally, the reporter attaches recent messages they decrypted on their own device. */
  evidence: z
    .array(
      z.object({
        messageId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
        senderId: z.uuid(),
        text: z.string().max(MESSAGE_MAX_LENGTH),
        createdAt: z.iso.datetime({ offset: true }),
      }),
    )
    .max(REPORT_EVIDENCE_MAX)
    .optional(),
  block: z.boolean().default(false),
});

const recoveryVerifierSchema = base64(64);
const recoveryBackupSchema = z.object({
  v: z.literal(1),
  salt: base64(64),
  iv: base64(32),
  ciphertext: base64(2000),
});

export const setRecoverySchema = z.object({
  password: z.string().min(1).max(128),
  verifier: recoveryVerifierSchema,
  /** The current key's id and the private keys sealed with the code; absent when there is no key to cover. */
  keyId: keyIdSchema.optional(),
  backup: recoveryBackupSchema.optional(),
});

export const recoveryChallengeSchema = z.object({
  username: z.string().trim().toLowerCase().min(1).max(64),
  verifier: recoveryVerifierSchema,
});

export const recoveryResetSchema = recoveryChallengeSchema.extend({
  newPassword: passwordSchema,
  /** The password backup rebuilt in the browser from the recovered keys, sealed with the new password. */
  keyBackup: z.object({ keyId: keyIdSchema, backup: keyBackupSchema }).optional(),
});

export const adminReportsQuerySchema = z.object({
  status: z.enum(["open", "resolved"]).default("open"),
  /** Opaque cursor from the previous page (see src/server/admin-service.ts). */
  before: z.string().max(100).optional(),
});

export const adminReportUpdateSchema = z.object({ resolved: z.boolean() });
export const adminUserUpdateSchema = z.object({ banned: z.boolean() });

export const deleteAccountSchema = z.object({ password: z.string().min(1).max(128) });

export const pushSubscriptionSchema = z.object({
  endpoint: z.url().max(2000).refine((url) => url.startsWith("https://"), t.validation.invalidUrl),
  keys: z.object({ p256dh: base64Url(200), auth: base64Url(100) }),
});

export const envelopeSchema = z.object({
  v: z.union([z.literal(1), z.literal(2)]),
  senderKeyId: keyIdSchema,
  ephemeralKey: publicKeySchema,
  iv: base64(32),
  ciphertext: base64(CIPHERTEXT_MAX),
  recipients: z
    .array(
      z.object({
        userId: z.uuid(),
        keyId: keyIdSchema,
        iv: base64(32),
        wrappedKey: base64(100),
      }),
    )
    .min(1)
    .max(GROUP_MEMBER_MAX + 1),
  signature: base64(200),
});

export const sendMessageSchema = z.object({
  conversationId: z.uuid(),
  clientId: z.uuid(),
  envelope: envelopeSchema,
  attachmentIds: z.array(z.uuid()).max(ATTACHMENTS_PER_MESSAGE).default([]),
});

export const editMessageSchema = z.object({
  messageId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  envelope: envelopeSchema,
});

export const reactSchema = z.object({
  messageId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  emoji: z.enum(REACTIONS).nullable(),
});

export const deleteMessageSchema = z.object({
  messageId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  scope: z.enum(["me", "everyone"]),
});

const attachmentSchema = z.object({
  id: z.uuid(),
  key: base64(44),
  iv: base64(16),
  name: z.string().min(1).max(ATTACHMENT_NAME_MAX),
  type: z.string().max(100),
  size: z.number().int().min(0).max(ATTACHMENT_MAX_BYTES),
  width: z.number().int().positive().max(100_000).optional(),
  height: z.number().int().positive().max(100_000).optional(),
});

/** Decrypted content comes from the sender, so it is untrusted and validated before being displayed. */
export const messageContentSchema = z
  .object({
    text: z.string().max(MESSAGE_MAX_LENGTH),
    forwarded: z.boolean(),
    attachments: z.array(attachmentSchema).max(ATTACHMENTS_PER_MESSAGE),
    replyTo: z
      .object({
        id: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
        senderId: z.uuid(),
        preview: z.string().max(REPLY_PREVIEW_MAX),
      })
      .optional(),
    edited: z.boolean().optional(),
  })
  .refine((content) => content.text.length > 0 || content.attachments.length > 0);

export const publishKeySchema = z.object({
  keyId: keyIdSchema,
  encryptionKey: publicKeySchema,
  signingKey: publicKeySchema,
  backup: keyBackupSchema,
  /** The backup will be opened with this password; the server verifies it so a typo cannot lock the account. */
  password: z.string().min(1).max(128),
  /** Do not overwrite a key another device published in the meantime. */
  expectedCurrentKeyId: keyIdSchema.nullable(),
});

export const typingSchema = z.object({
  conversationId: z.uuid(),
  isTyping: z.boolean(),
});

export const clearConversationSchema = z.object({
  conversationId: z.uuid(),
  hidden: z.boolean(),
});

export const readSchema = z.object({
  conversationId: z.uuid(),
  messageId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});
