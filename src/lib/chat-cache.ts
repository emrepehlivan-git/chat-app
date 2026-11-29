import type { InfiniteData, QueryClient, QueryKey } from "@tanstack/react-query";
import type {
  ChatMessage,
  ConversationClear,
  ConversationSummary,
  MessagePage,
  MessageRef,
  PublicUser,
  ReactionEvent,
} from "./types";

export const queryKeys = {
  me: ["me"] as const,
  conversations: ["conversations"] as const,
  messages: (conversationId: string) => ["messages", conversationId] as const,
  memberKeys: (conversationId?: string) =>
    (conversationId === undefined ? ["member-keys"] : ["member-keys", conversationId]) as readonly string[],
  users: (q: string) => ["users", q] as const,
  blocks: ["blocks"] as const,
  sessions: ["sessions"] as const,
  pushConfig: ["push-config"] as const,
  recovery: ["recovery"] as const,
  adminReports: (status: "open" | "resolved") => ["admin-reports", status] as const,
  usernameAvailable: (username?: string) =>
    (username === undefined ? ["username-available"] : ["username-available", username]) as readonly string[],
};

/**
 * An in-flight request may carry data from before a socket event and overwrite what was written to
 * the cache when it returns. If such a request exists, it is cancelled and started again.
 */
async function refetchIfInFlight(client: QueryClient, queryKey: QueryKey) {
  if (client.getQueryState(queryKey)?.fetchStatus === "fetching") {
    // On the first load invalidateQueries joins the in-flight request instead of cancelling it; cancel explicitly first.
    await client.cancelQueries({ queryKey });
    await client.invalidateQueries({ queryKey });
  }
}

/**
 * Adds a message to the cache. pages[0] is the newest page; the same id is never inserted twice.
 * Once the returned promise settles the message is in the cache.
 */
export function insertMessage(client: QueryClient, message: ChatMessage) {
  const queryKey = queryKeys.messages(message.conversationId);
  client.setQueryData<InfiniteData<MessagePage, number | undefined>>(
    queryKey,
    (data) => {
      if (!data) return data;
      if (data.pages.some((page) => page.messages.some((m) => m.id === message.id))) return data;
      const [newest, ...rest] = data.pages;
      const merged = [...newest.messages, message].sort((a, b) => a.id - b.id);
      return { ...data, pages: [{ ...newest, messages: merged }, ...rest] };
    },
  );
  return refetchIfInFlight(client, queryKey);
}

/** Updates the conversation list for a new message. Returns false if the conversation is not in the list. */
export function applyMessageToConversations(client: QueryClient, message: ChatMessage, myId: string) {
  let found = false;
  client.setQueryData<ConversationSummary[]>(queryKeys.conversations, (list) => {
    if (!list) return list;
    const target = list.find((c) => c.id === message.conversationId);
    if (!target) return list;
    found = true;
    // The same message can arrive both from the ack and from the broadcast.
    if (target.lastMessage && target.lastMessage.id >= message.id) return list;
    const updated: ConversationSummary = {
      ...target,
      lastMessage: message,
      lastMessageAt: message.createdAt,
      unreadCount: message.senderId === myId ? target.unreadCount : target.unreadCount + 1,
      // The server also moves the sender's read cursor to this message.
      members: target.members.map((m) =>
        m.id === message.senderId
          ? { ...m, lastReadMessageId: Math.max(m.lastReadMessageId, message.id) }
          : m,
      ),
    };
    return [updated, ...list.filter((c) => c.id !== message.conversationId)];
  });
  void refetchIfInFlight(client, queryKeys.conversations);
  return found;
}

function updateMessagePages(
  client: QueryClient,
  conversationId: string,
  change: (messages: ChatMessage[]) => ChatMessage[],
) {
  const queryKey = queryKeys.messages(conversationId);
  client.setQueryData<InfiniteData<MessagePage, number | undefined>>(queryKey, (data) =>
    data && { ...data, pages: data.pages.map((page) => ({ ...page, messages: change(page.messages) })) },
  );
  void refetchIfInFlight(client, queryKey);
}

const toTombstone = (message: ChatMessage): ChatMessage => ({
  ...message,
  body: "",
  forwarded: false,
  attachments: [],
  replyTo: null,
  edited: false,
  reactions: [],
  security: "deleted",
});

/** The edited version replaces the old one; the list preview is updated too. */
export function applyMessageEdited(client: QueryClient, message: ChatMessage) {
  updateMessagePages(client, message.conversationId, (messages) =>
    messages.map((m) => (m.id === message.id ? message : m)),
  );
  client.setQueryData<ConversationSummary[]>(queryKeys.conversations, (list) =>
    list?.map((c) => (c.lastMessage?.id === message.id ? { ...c, lastMessage: message } : c)),
  );
}

export function applyReaction(client: QueryClient, { conversationId, messageId, userId, emoji }: ReactionEvent) {
  updateMessagePages(client, conversationId, (messages) =>
    messages.map((m) => {
      if (m.id !== messageId) return m;
      const others = m.reactions.filter((r) => r.userId !== userId);
      return { ...m, reactions: emoji ? [...others, { userId, emoji }] : others };
    }),
  );
}

/** Removed from or left the group: the conversation and its messages leave this device too. */
export function applyConversationRemoved(client: QueryClient, conversationId: string) {
  client.removeQueries({ queryKey: queryKeys.messages(conversationId) });
  client.removeQueries({ queryKey: queryKeys.memberKeys(conversationId) });
  client.setQueryData<ConversationSummary[]>(queryKeys.conversations, (list) =>
    list?.filter((c) => c.id !== conversationId),
  );
  void refetchIfInFlight(client, queryKeys.conversations);
}

/** A message deleted for everyone loses its content in memory as well; the row stays as "deleted". */
export function applyMessageDeleted(client: QueryClient, { conversationId, messageId }: MessageRef) {
  updateMessagePages(client, conversationId, (messages) =>
    messages.map((m) => (m.id === messageId ? toTombstone(m) : m)),
  );
  client.setQueryData<ConversationSummary[]>(queryKeys.conversations, (list) =>
    list?.map((c) =>
      c.id === conversationId && c.lastMessage?.id === messageId
        ? { ...c, lastMessage: toTombstone(c.lastMessage) }
        : c,
    ),
  );
  void refetchIfInFlight(client, queryKeys.conversations);
}

/** "Delete for me". If it was the last message, the server knows the previous one for the preview. */
export function applyMessageHidden(client: QueryClient, { conversationId, messageId }: MessageRef) {
  updateMessagePages(client, conversationId, (messages) => messages.filter((m) => m.id !== messageId));
  const wasLast = client
    .getQueryData<ConversationSummary[]>(queryKeys.conversations)
    ?.some((c) => c.id === conversationId && c.lastMessage?.id === messageId);
  if (wasLast) void client.invalidateQueries({ queryKey: queryKeys.conversations });
}

/** "Clear chat" removes messages for this user only; "delete chat" also removes it from the list. */
export function applyConversationCleared(client: QueryClient, { conversationId, hidden }: ConversationClear) {
  const queryKey = queryKeys.messages(conversationId);
  if (hidden) {
    client.removeQueries({ queryKey });
    client.setQueryData<ConversationSummary[]>(queryKeys.conversations, (list) =>
      list?.filter((c) => c.id !== conversationId),
    );
  } else {
    client.setQueryData<InfiniteData<MessagePage, number | undefined>>(queryKey, (data) =>
      data && { pages: [{ messages: [], nextCursor: null }], pageParams: [undefined] },
    );
    client.setQueryData<ConversationSummary[]>(queryKeys.conversations, (list) =>
      list?.map((c) => (c.id === conversationId ? { ...c, lastMessage: null, unreadCount: 0 } : c)),
    );
    // A message arriving during the clear must not be lost.
    void client.invalidateQueries({ queryKey });
  }
  void refetchIfInFlight(client, queryKeys.conversations);
}

/** Updates every place a user's name appears when it changes. */
export function applyUserUpdate(client: QueryClient, user: PublicUser) {
  client.setQueryData<PublicUser>(queryKeys.me, (me) => (me?.id === user.id ? user : me));
  client.setQueryData<ConversationSummary[]>(queryKeys.conversations, (list) =>
    list?.map((c) =>
      c.members.some((m) => m.id === user.id)
        ? { ...c, members: c.members.map((m) => (m.id === user.id ? { ...m, ...user } : m)) }
        : c,
    ),
  );
  void refetchIfInFlight(client, queryKeys.conversations);
  void client.invalidateQueries({ queryKey: ["users"] });
}

export function applyRead(
  client: QueryClient,
  payload: { conversationId: string; userId: string; messageId: number },
  myId: string,
) {
  client.setQueryData<ConversationSummary[]>(queryKeys.conversations, (list) =>
    list?.map((c) => {
      if (c.id !== payload.conversationId) return c;
      const isMe = payload.userId === myId;
      return {
        ...c,
        // Do not reset the counter if a message arrived after the read point.
        unreadCount:
          isMe && (c.lastMessage?.id ?? 0) <= payload.messageId ? 0 : c.unreadCount,
        members: c.members.map((m) =>
          m.id === payload.userId
            ? { ...m, lastReadMessageId: Math.max(m.lastReadMessageId, payload.messageId) }
            : m,
        ),
      };
    }),
  );
  void refetchIfInFlight(client, queryKeys.conversations);
}
