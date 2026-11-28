import { z } from "zod";

export const MESSAGE_MAX_LENGTH = 4000;

/** Sohbet içi arama istemcide çalışır; en fazla bu kadar mesaj çözülüp taranır. */
export const SEARCH_SCAN_LIMIT = 2000;

export const MESSAGE_PAGE_MAX = 200;

export const ATTACHMENT_MAX_BYTES = 50 * 1024 * 1024;
export const ATTACHMENTS_PER_MESSAGE = 10;
/** AES-GCM her dosyaya 16 baytlık doğrulama etiketi ekler. */
export const ATTACHMENT_TAG_BYTES = 16;
export const ATTACHMENT_NAME_MAX = 200;
export const FORWARD_TARGET_MAX = 5;
export const DELETE_FOR_EVERYONE_WINDOW_MS = 48 * 60 * 60 * 1000;
export const SOCKET_MAX_BYTES = 128 * 1024;
/** Mesaj gönderildikten sonra bu süre içinde düzenlenebilir. */
export const EDIT_WINDOW_MS = 15 * 60 * 1000;
export const REPLY_PREVIEW_MAX = 200;
export const REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"] as const;
export const REPORT_EVIDENCE_MAX = 10;

/** Kurucu dahil bir grubun en fazla üye sayısı. */
export const GROUP_MEMBER_MAX = 100;
// İçerik JSON'dur: 4000 karakterlik metnin en kötü kaçışlı hâli ve 10 ekin bilgileri base64 ile buraya sığar.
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
  .regex(/^[a-z0-9_]{3,24}$/, "Kullanıcı adı e-posta adresi olamaz. 3-24 karakter olmalı ve yalnızca İngilizce harf, rakam ve _ içermeli.");

export const passwordSchema = z
  .string()
  .min(8, "Şifre en az 8 karakter olmalı.")
  .max(128, "Şifre en fazla 128 karakter olabilir.");

export const displayNameSchema = z
  .string()
  .trim()
  .min(1, "Adınızı yazın.")
  .max(48, "Ad en fazla 48 karakter olabilir.");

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
    /** Şifre değişirken anahtar yedeği de yeni şifreyle yeniden şifrelenmiş olarak gelir. */
    keyBackup: z.object({ keyId: keyIdSchema, backup: keyBackupSchema }).optional(),
  })
  .superRefine(({ currentPassword, newPassword }, ctx) => {
    if (!newPassword) return;
    if (!currentPassword) {
      ctx.addIssue({ code: "custom", path: ["currentPassword"], message: "Mevcut şifrenizi yazın." });
    } else if (currentPassword === newPassword) {
      ctx.addIssue({ code: "custom", path: ["newPassword"], message: "Yeni şifre mevcut şifreden farklı olmalı." });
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
    name: z.string().trim().min(1, "Grup adını yazın.").max(64, "Grup adı en fazla 64 karakter olabilir."),
    memberIds: z.array(z.uuid()).min(2, "Grup için en az iki kişi seçin.").max(GROUP_MEMBER_MAX - 1),
  }),
]);

export const groupNameSchema = z
  .string()
  .trim()
  .min(1, "Grup adını yazın.")
  .max(64, "Grup adı en fazla 64 karakter olabilir.");

export const renameGroupSchema = z.object({ name: groupNameSchema });

export const addMembersSchema = z.object({
  userIds: z.array(z.uuid()).min(1, "En az bir kişi seçin.").max(GROUP_MEMBER_MAX - 1),
});

export const memberRoleSchema = z.object({ role: z.enum(["admin", "member"]) });

export const reportSchema = z.object({
  userId: z.uuid(),
  conversationId: z.uuid().optional(),
  reason: z.enum(["spam", "harassment", "inappropriate", "impersonation", "other"]),
  note: z.string().trim().max(1000).optional(),
  /** Şikâyet eden kendi cihazında çözdüğü son mesajları isteğe bağlı olarak ekler. */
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

export const deleteAccountSchema = z.object({ password: z.string().min(1).max(128) });

export const pushSubscriptionSchema = z.object({
  endpoint: z.url().max(2000).refine((url) => url.startsWith("https://"), "Geçersiz adres."),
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

/** Şifresi çözülen içerik gönderenden gelir, bu yüzden güvenilmez ve ekranda kullanılmadan denetlenir. */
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
  /** Yedek bu şifreyle açılacak; yanlış yazılmış bir şifre hesabı kilitlemesin diye sunucu doğrular. */
  password: z.string().min(1).max(128),
  /** Araya başka bir cihazın yayımladığı anahtar girerse üzerine yazılmasın. */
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
