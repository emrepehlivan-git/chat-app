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
  editedAt: string | null;
  reactions: Reaction[];
};

/** Şifrelenmez; sunucu görür. Kişi başına bir tepki. */
export type Reaction = { userId: string; emoji: string };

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
  /** Yanıtlanan mesajın kısa alıntısı; şifreli içeriğin parçasıdır, sunucu hangi mesaja yanıt verildiğini görmez. */
  replyTo?: ReplyRef;
  /** Düzenlenmiş sürüm. İmzalı içerikte olduğu için sunucu etiketi sahteleyemez. */
  edited?: boolean;
};

export type ReplyRef = { id: number; senderId: string; preview: string };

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
  replyTo: ReplyRef | null;
  edited: boolean;
  reactions: Reaction[];
  security: MessageSecurity;
  createdAt: string;
};

export type MemberRole = "admin" | "member";
export type ConversationMember = PublicUser & { lastReadMessageId: number; role: MemberRole };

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
  /** blocked: birebir sohbette engel var veya karşı hesap silinmiş. */
  /**
   * memberIds: stale_keys ile gelir; zarfın şifrelenmesi gereken kişiler. İstemcinin üye listesi eskiyse
   * (ör. gruba yeni biri eklendi) veya düzenlenen mesajı görmeyen üyeler varsa yeniden şifreleme buna göre yapılır.
   */
  | { ok: false; error: string; code?: "stale_keys" | "blocked"; memberIds?: string[] };

export type DeleteScope = "me" | "everyone";
export type DeleteAck = { ok: true } | { ok: false; error: string };
export type EditAck = SendAck;
export type ReactionEvent = MessageRef & { userId: string; emoji: string | null };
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
  /** Mesajın metni düzenlendi; yeni zarf gelir. */
  "message:edited": (message: WireMessage) => void;
  "message:reaction": (payload: ReactionEvent) => void;
  /** Grup adı, üyeler veya roller değişti. */
  "conversation:updated": (payload: { conversationId: string }) => void;
  /** Kullanıcı gruptan çıkarıldı veya ayrıldı; sohbet bu kullanıcının listesinden kalkar. */
  "conversation:removed": (payload: { conversationId: string }) => void;
  /** Engelleme listesi değişti; yalnızca kendi cihazlarına gider. */
  "blocks:updated": () => void;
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
  "message:edit": (
    payload: { messageId: number; envelope: MessageEnvelope },
    ack: (result: EditAck) => void,
  ) => void;
  "message:react": (
    payload: { messageId: number; emoji: string | null },
    ack: (result: DeleteAck) => void,
  ) => void;
  /** Kişi listesi değişince (yeni sohbet, yeni üye) çevrimiçi bilgisini yeniden ister. */
  "presence:sync": () => void;
  typing: (payload: { conversationId: string; isTyping: boolean }) => void;
  "conversation:read": (payload: { conversationId: string; messageId: number }) => void;
};

export type SessionInfo = {
  id: string;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: string;
  updatedAt: string;
  current: boolean;
};

export type ReportReason = "spam" | "harassment" | "inappropriate" | "impersonation" | "other";
