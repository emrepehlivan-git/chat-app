import { create } from "zustand";
import { t } from "@/lib/i18n";
import type { Attachment, ChatMessage, ReplyRef } from "@/lib/types";
import { ATTACHMENT_MAX_BYTES, ATTACHMENTS_PER_MESSAGE } from "@/lib/validation";

/** A newly picked file, or an existing attachment of a message being forwarded. */
export type OutgoingAttachment = File | Attachment;

export type PendingMessage = {
  clientId: string;
  conversationId: string;
  body: string;
  attachments: OutgoingAttachment[];
  forwarded: boolean;
  replyTo?: ReplyRef;
  createdAt: string;
  failed: boolean;
  error?: string;
  /** Upload progress, from 0 to 1. */
  progress?: number;
};

export type ConnectionStatus = "connecting" | "connected" | "disconnected";

type ChatState = {
  connection: ConnectionStatus;
  onlineUserIds: Set<string>;
  /** conversationId -> ids of users currently typing */
  typing: Record<string, string[]>;
  drafts: Record<string, string>;
  draftFiles: Record<string, File[]>;
  draftFileErrors: Record<string, string | undefined>;
  /** Messages awaiting server confirmation or that failed to send. */
  pending: Record<string, PendingMessage[]>;
  newChatOpen: boolean;
  profileOpen: boolean;
  settingsOpen: boolean;
  /** Reply quote shown above the composer. */
  replying: Record<string, ReplyRef | undefined>;
  /** The message being edited and the draft from before editing started. */
  editing: Record<string, { message: ChatMessage; previousDraft: string } | undefined>;

  setConnection: (status: ConnectionStatus) => void;
  setOnlineUsers: (ids: string[]) => void;
  setUserOnline: (id: string, online: boolean) => void;
  setTyping: (conversationId: string, userId: string, isTyping: boolean) => void;
  setDraft: (conversationId: string, value: string) => void;
  /** Files over the limit are not added; the reason goes to the conversation's error slot. */
  addDraftFiles: (conversationId: string, files: File[]) => void;
  removeDraftFile: (conversationId: string, index: number) => void;
  clearDraftFiles: (conversationId: string) => void;
  setPendingProgress: (conversationId: string, clientId: string, progress: number) => void;
  addPending: (message: PendingMessage) => void;
  markPendingFailed: (conversationId: string, clientId: string, error: string) => void;
  retryPending: (conversationId: string, clientId: string) => void;
  removePending: (conversationId: string, clientId: string) => void;
  setNewChatOpen: (open: boolean) => void;
  setProfileOpen: (open: boolean) => void;
  setSettingsOpen: (open: boolean) => void;
  startReply: (conversationId: string, reply: ReplyRef) => void;
  cancelReply: (conversationId: string) => void;
  startEdit: (message: ChatMessage) => void;
  /** When editing ends or is cancelled, the previous draft comes back. */
  endEdit: (conversationId: string) => void;
};

export const useChatStore = create<ChatState>((set) => ({
  connection: "connecting",
  onlineUserIds: new Set(),
  typing: {},
  drafts: {},
  draftFiles: {},
  draftFileErrors: {},
  pending: {},
  newChatOpen: false,
  profileOpen: false,
  settingsOpen: false,
  replying: {},
  editing: {},

  setConnection: (connection) => set({ connection }),
  setOnlineUsers: (ids) => set({ onlineUserIds: new Set(ids) }),
  setUserOnline: (id, online) =>
    set((state) => {
      const next = new Set(state.onlineUserIds);
      if (online) next.add(id);
      else next.delete(id);
      return { onlineUserIds: next };
    }),
  setTyping: (conversationId, userId, isTyping) =>
    set((state) => {
      const current = state.typing[conversationId] ?? [];
      if (isTyping === current.includes(userId)) return state;
      return {
        typing: {
          ...state.typing,
          [conversationId]: isTyping
            ? [...current, userId]
            : current.filter((id) => id !== userId),
        },
      };
    }),
  setDraft: (conversationId, value) =>
    set((state) => ({ drafts: { ...state.drafts, [conversationId]: value } })),
  addDraftFiles: (conversationId, files) =>
    set((state) => {
      const current = state.draftFiles[conversationId] ?? [];
      const fitting = files.filter((file) => file.size <= ATTACHMENT_MAX_BYTES);
      const room = ATTACHMENTS_PER_MESSAGE - current.length;
      const error =
        fitting.length < files.length
          ? t.errors.attachment.tooLarge
          : fitting.length > room
            ? t.chat.tooManyFiles(ATTACHMENTS_PER_MESSAGE)
            : undefined;
      return {
        draftFiles: { ...state.draftFiles, [conversationId]: [...current, ...fitting.slice(0, Math.max(room, 0))] },
        draftFileErrors: { ...state.draftFileErrors, [conversationId]: error },
      };
    }),
  removeDraftFile: (conversationId, index) =>
    set((state) => ({
      draftFiles: {
        ...state.draftFiles,
        [conversationId]: (state.draftFiles[conversationId] ?? []).filter((_, i) => i !== index),
      },
      draftFileErrors: { ...state.draftFileErrors, [conversationId]: undefined },
    })),
  clearDraftFiles: (conversationId) =>
    set((state) => ({
      draftFiles: { ...state.draftFiles, [conversationId]: [] },
      draftFileErrors: { ...state.draftFileErrors, [conversationId]: undefined },
    })),
  setPendingProgress: (conversationId, clientId, progress) =>
    set((state) => ({
      pending: {
        ...state.pending,
        [conversationId]: (state.pending[conversationId] ?? []).map((m) =>
          m.clientId === clientId ? { ...m, progress } : m,
        ),
      },
    })),
  addPending: (message) =>
    set((state) => ({
      pending: {
        ...state.pending,
        [message.conversationId]: [...(state.pending[message.conversationId] ?? []), message],
      },
    })),
  markPendingFailed: (conversationId, clientId, error) =>
    set((state) => ({
      pending: {
        ...state.pending,
        [conversationId]: (state.pending[conversationId] ?? []).map((m) =>
          m.clientId === clientId ? { ...m, failed: true, error } : m,
        ),
      },
    })),
  retryPending: (conversationId, clientId) =>
    set((state) => ({
      pending: {
        ...state.pending,
        [conversationId]: (state.pending[conversationId] ?? []).map((m) =>
          m.clientId === clientId ? { ...m, failed: false, error: undefined, progress: undefined } : m,
        ),
      },
    })),
  removePending: (conversationId, clientId) =>
    set((state) => {
      const current = state.pending[conversationId];
      if (!current?.some((m) => m.clientId === clientId)) return state;
      return {
        pending: {
          ...state.pending,
          [conversationId]: current.filter((m) => m.clientId !== clientId),
        },
      };
    }),
  setNewChatOpen: (newChatOpen) => set({ newChatOpen }),
  setProfileOpen: (profileOpen) => set({ profileOpen }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  startReply: (conversationId, reply) =>
    set((state) => ({
      replying: { ...state.replying, [conversationId]: reply },
      // Reply and edit never happen at the same time.
      ...(state.editing[conversationId] ? endEditState(state, conversationId) : {}),
    })),
  cancelReply: (conversationId) =>
    set((state) => ({ replying: { ...state.replying, [conversationId]: undefined } })),
  startEdit: (message) =>
    set((state) => {
      const id = message.conversationId;
      const previousDraft = state.editing[id]?.previousDraft ?? state.drafts[id] ?? "";
      return {
        editing: { ...state.editing, [id]: { message, previousDraft } },
        drafts: { ...state.drafts, [id]: message.body },
        replying: { ...state.replying, [id]: undefined },
      };
    }),
  endEdit: (conversationId) => set((state) => endEditState(state, conversationId)),
}));

function endEditState(state: ChatState, conversationId: string): Partial<ChatState> {
  const current = state.editing[conversationId];
  if (!current) return {};
  return {
    editing: { ...state.editing, [conversationId]: undefined },
    drafts: { ...state.drafts, [conversationId]: current.previousDraft },
  };
}
