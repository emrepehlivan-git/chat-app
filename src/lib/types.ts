export type PublicUser = {
  id: string;
  username: string;
  displayName: string;
};

/** Uçtan uca şifreli mesaj. Sunucu bunu olduğu gibi saklar ve iletir, içeriğini okuyamaz. */
export type MessageEnvelope = {
  /** v1: içerik düz metindir. v2: içerik JSON'dur (MessageContent). */
  v: 1 | 2;
  senderKeyId: string;
  ephemeralKey: string;
  iv: string;
  ciphertext: string;
  recipients: { userId: string; keyId: string; iv: string; wrappedKey: string }[];
  signature: string;
};

/** Özel anahtarların hesap şifresinden türetilen anahtarla şifrelenmiş kopyası. v1 eski kurtarma anahtarlı biçimdir. */
export type KeyBackup = {
  v: 1 | 2;
  iterations?: number;
  salt: string;
  iv: string;
  ciphertext: string;
};

export type KeyBundle = {
  userId: string;
  keyId: string;
  encryptionKey: string;
  signingKey: string;
  /** Sıfırlanan eski anahtarlar, eski mesajların imzasını doğrulamak için saklanır. */
  current: boolean;
};

export type OwnKeyRecord = KeyBundle & { backup: KeyBackup | null };

/** Sunucunun gönderdiği hâli. Şifrelemeden önce yazılmış mesajlarda `body` doludur, sonrakilerde `envelope`. */
export type WireMessage = {
  id: number;
  conversationId: string;
  senderId: string;
  clientId: string;
  body: string | null;
  envelope: MessageEnvelope | null;
  createdAt: string;
  deletedAt: string | null;
};

/** Ek dosyanın şifreli mesajın içinde taşınan bilgileri. Sunucu yalnızca `id` ve boyutu görür. */
export type Attachment = {
  id: string;
  /** Dosyaya özel AES-256-GCM anahtarı. */
  key: string;
  iv: string;
  name: string;
  type: string;
  size: number;
  width?: number;
  height?: number;
};

/** v2 zarfın şifreli içeriği. */
export type MessageContent = {
  text: string;
  forwarded: boolean;
  attachments: Attachment[];
};

/**
 * encrypted: imza doğrulandı ve çözüldü.
 * failed: çözülemedi veya imza geçersiz; `body` boştur.
 * legacy: şifreleme gelmeden önce düz metin olarak saklanmış.
 * deleted: gönderen herkesten sildi; içerik sunucudan da kalktı.
 */
export type MessageSecurity = "encrypted" | "failed" | "legacy" | "deleted";

export type ChatMessage = {
  id: number;
  conversationId: string;
  senderId: string;
  clientId: string;
  body: string;
  forwarded: boolean;
  attachments: Attachment[];
  security: MessageSecurity;
  createdAt: string;
};

export type ConversationMember = PublicUser & { lastReadMessageId: number };

type ConversationFields = {
  id: string;
  type: "direct" | "group";
  name: string | null;
  lastMessageAt: string;
  unreadCount: number;
  members: ConversationMember[];
};

export type WireConversationSummary = ConversationFields & { lastMessage: WireMessage | null };
export type ConversationSummary = ConversationFields & { lastMessage: ChatMessage | null };

export type WireMessagePage = {
  messages: WireMessage[]; // eskiden yeniye
  nextCursor: number | null;
};

export type MessagePage = {
  messages: ChatMessage[]; // eskiden yeniye
  nextCursor: number | null;
};

export type SendAck =
  | { ok: true; message: WireMessage }
  /** stale_keys: alıcı anahtarları güncel değil; istemci yenileyip yeniden şifreler. */
  | { ok: false; error: string; code?: "stale_keys" };

export type DeleteScope = "me" | "everyone";
export type DeleteAck = { ok: true } | { ok: false; error: string };
export type MessageRef = { conversationId: string; messageId: number };
/** hidden: "Sohbeti sil" (listeden de kalkar). false: "Sohbeti temizle". */
export type ConversationClear = { conversationId: string; hidden: boolean };

export type ServerToClientEvents = {
  "message:new": (message: WireMessage) => void;
  /** Mesaj herkesten silindi. */
  "message:deleted": (payload: MessageRef) => void;
  /** Kullanıcı mesajı kendinden sildi; yalnızca kendi diğer cihazlarına gider. */
  "message:hidden": (payload: MessageRef) => void;
  "conversation:new": (payload: { conversationId: string }) => void;
  /** Kullanıcı sohbeti kendisi için temizledi veya sildi; yalnızca kendi cihazlarına gider. */
  "conversation:cleared": (payload: ConversationClear) => void;
  "conversation:read": (payload: {
    conversationId: string;
    userId: string;
    messageId: number;
  }) => void;
  typing: (payload: { conversationId: string; userId: string; isTyping: boolean }) => void;
  "presence:snapshot": (userIds: string[]) => void;
  "presence:update": (payload: { userId: string; online: boolean }) => void;
  "user:updated": (user: PublicUser) => void;
  "keys:updated": (payload: { userId: string; keyId: string }) => void;
};

export type ClientToServerEvents = {
  "message:send": (
    payload: { conversationId: string; clientId: string; envelope: MessageEnvelope; attachmentIds: string[] },
    ack: (result: SendAck) => void,
  ) => void;
  "message:delete": (
    payload: { messageId: number; scope: DeleteScope },
    ack: (result: DeleteAck) => void,
  ) => void;
  "conversation:clear": (payload: ConversationClear, ack: (result: DeleteAck) => void) => void;
  typing: (payload: { conversationId: string; isTyping: boolean }) => void;
  "conversation:read": (payload: { conversationId: string; messageId: number }) => void;
};
