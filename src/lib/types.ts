export type PublicUser = {
  id: string;
  username: string;
  displayName: string;
};

/** End-to-end encrypted message. The server stores and relays it as is and cannot read it. */
export type MessageEnvelope = {
  /** v1: content is plain text. v2: content is JSON (MessageContent). */
  v: 1 | 2;
  senderKeyId: string;
  ephemeralKey: string;
  iv: string;
  ciphertext: string;
  recipients: { userId: string; keyId: string; iv: string; wrappedKey: string }[];
  signature: string;
};

/** Private keys encrypted with a key derived from the account password. v1 is the legacy recovery-key format. */
export type KeyBackup = {
  v: 1 | 2;
  iterations?: number;
  salt: string;
  iv: string;
  ciphertext: string;
};

/** Private keys sealed with a key derived (HKDF) from the recovery code; see src/lib/e2e/recovery.ts. */
export type RecoveryBackup = {
  v: 1;
  salt: string;
  iv: string;
  ciphertext: string;
};

export type KeyBundle = {
  userId: string;
  keyId: string;
  encryptionKey: string;
  signingKey: string;
  /** Retired keys are kept to verify the signatures of older messages. */
  current: boolean;
};

export type OwnKeyRecord = KeyBundle & { backup: KeyBackup | null };

/** As sent by the server. Messages written before encryption have `body`, later ones `envelope`. */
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

/** Not encrypted; the server sees it. One reaction per person. */
export type Reaction = { userId: string; emoji: string };

/** Attachment details carried inside the encrypted message. The server only sees `id` and size. */
export type Attachment = {
  id: string;
  /** Per-file AES-256-GCM key. */
  key: string;
  iv: string;
  name: string;
  type: string;
  size: number;
  width?: number;
  height?: number;
};

/** Encrypted content of a v2 envelope. */
export type MessageContent = {
  text: string;
  forwarded: boolean;
  attachments: Attachment[];
  /** Short quote of the replied-to message; part of the encrypted content, so the server cannot see what was replied to. */
  replyTo?: ReplyRef;
  /** Edited version. Part of the signed content, so the server cannot forge the label. */
  edited?: boolean;
};

export type ReplyRef = { id: number; senderId: string; preview: string };

/**
 * encrypted: signature verified and decrypted.
 * failed: could not be decrypted or the signature is invalid; `body` is empty.
 * legacy: stored as plain text before encryption existed.
 * deleted: the sender deleted it for everyone; the content is gone from the server too.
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
  messages: WireMessage[]; // oldest to newest
  nextCursor: number | null;
};

export type MessagePage = {
  messages: ChatMessage[]; // oldest to newest
  nextCursor: number | null;
};

export type SendAck =
  | { ok: true; message: WireMessage }
  /** stale_keys: recipient keys are out of date; the client refreshes them and re-encrypts. */
  /** blocked: a block exists in the direct conversation or the other account was deleted. */
  /**
   * memberIds: sent with stale_keys; the people the envelope must be encrypted for. Used for the retry when
   * the client's member list is stale (e.g. someone joined the group) or some members cannot see the edited message.
   */
  | { ok: false; error: string; code?: "stale_keys" | "blocked"; memberIds?: string[] };

export type DeleteScope = "me" | "everyone";
export type DeleteAck = { ok: true } | { ok: false; error: string };
export type EditAck = SendAck;
export type ReactionEvent = MessageRef & { userId: string; emoji: string | null };
export type MessageRef = { conversationId: string; messageId: number };
/** hidden: "delete chat" (also leaves the list). false: "clear chat". */
export type ConversationClear = { conversationId: string; hidden: boolean };

export type ServerToClientEvents = {
  "message:new": (message: WireMessage) => void;
  /** Message deleted for everyone. */
  "message:deleted": (payload: MessageRef) => void;
  /** The user deleted the message for themselves; sent only to their own other devices. */
  "message:hidden": (payload: MessageRef) => void;
  "conversation:new": (payload: { conversationId: string }) => void;
  /** The message text was edited; carries the new envelope. */
  "message:edited": (message: WireMessage) => void;
  "message:reaction": (payload: ReactionEvent) => void;
  /** Group name, members or roles changed. */
  "conversation:updated": (payload: { conversationId: string }) => void;
  /** The user was removed from or left the group; the conversation leaves their list. */
  "conversation:removed": (payload: { conversationId: string }) => void;
  /** The block list changed; sent only to the user's own devices. */
  "blocks:updated": () => void;
  /** The user cleared or deleted the conversation for themselves; sent only to their own devices. */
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
  /** Requests presence again after the contact list changes (new conversation, new member). */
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

export type ReportEvidence = { messageId: number; senderId: string; text: string; createdAt: string };

export type AdminReport = {
  id: string;
  reason: ReportReason;
  note: string | null;
  evidence: ReportEvidence[];
  conversationId: string | null;
  createdAt: string;
  resolvedAt: string | null;
  /** Username of the moderator who resolved it. */
  resolvedBy: string | null;
  /** null when the account was deleted. */
  reporter: PublicUser | null;
  reported: (PublicUser & { bannedAt: string | null; isAdmin: boolean; openReports: number }) | null;
};

export type AdminReportPage = { reports: AdminReport[]; nextCursor: string | null };

export type RecoveryStatus = { configured: false } | { configured: true; coversCurrentKey: boolean; createdAt: string };
