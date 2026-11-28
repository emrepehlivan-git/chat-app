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
  usernameAvailable: (username?: string) =>
    (username === undefined ? ["username-available"] : ["username-available", username]) as readonly string[],
};

/**
 * Yoldaki bir istek, socket olayından önceki veriyi taşıyor olabilir ve dönünce önbelleğe
 * yazılanı ezer. Böyle bir istek varsa iptal edilip yenisi başlatılır.
 */
async function refetchIfInFlight(client: QueryClient, queryKey: QueryKey) {
  if (client.getQueryState(queryKey)?.fetchStatus === "fetching") {
    // İlk yüklemede invalidateQueries yoldaki isteğe katılır, onu iptal etmez; önce açıkça iptal edilmeli.
    await client.cancelQueries({ queryKey });
    await client.invalidateQueries({ queryKey });
  }
}

/**
 * Mesajı önbelleğe ekler. pages[0] en yeni sayfadır; aynı kimlik ikinci kez eklenmez.
 * Dönen promise tamamlandığında mesaj önbellektedir.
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

/** Sohbet listesini yeni mesaja göre günceller. Sohbet listede yoksa false döner. */
export function applyMessageToConversations(client: QueryClient, message: ChatMessage, myId: string) {
  let found = false;
  client.setQueryData<ConversationSummary[]>(queryKeys.conversations, (list) => {
    if (!list) return list;
    const target = list.find((c) => c.id === message.conversationId);
    if (!target) return list;
    found = true;
    // Aynı mesaj hem onaydan hem yayından gelebilir.
    if (target.lastMessage && target.lastMessage.id >= message.id) return list;
    const updated: ConversationSummary = {
      ...target,
      lastMessage: message,
      lastMessageAt: message.createdAt,
      unreadCount: message.senderId === myId ? target.unreadCount : target.unreadCount + 1,
      // Sunucu da gönderenin okuma imlecini bu mesaja taşır.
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

/** Düzenlenen mesajın yeni sürümü eskisinin yerine geçer; liste önizlemesi de güncellenir. */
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

/** Gruptan çıkarıldı veya ayrıldı: sohbet ve mesajları bu cihazdan da kalkar. */
export function applyConversationRemoved(client: QueryClient, conversationId: string) {
  client.removeQueries({ queryKey: queryKeys.messages(conversationId) });
  client.removeQueries({ queryKey: queryKeys.memberKeys(conversationId) });
  client.setQueryData<ConversationSummary[]>(queryKeys.conversations, (list) =>
    list?.filter((c) => c.id !== conversationId),
  );
  void refetchIfInFlight(client, queryKeys.conversations);
}

/** Herkesten silinen mesajın içeriği bellekten de kalkar, satırı "silindi" olarak kalır. */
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

/** "Benden sil". Son mesaj kaldırıldıysa önizleme için bir öncekini sunucu bilir. */
export function applyMessageHidden(client: QueryClient, { conversationId, messageId }: MessageRef) {
  updateMessagePages(client, conversationId, (messages) => messages.filter((m) => m.id !== messageId));
  const wasLast = client
    .getQueryData<ConversationSummary[]>(queryKeys.conversations)
    ?.some((c) => c.id === conversationId && c.lastMessage?.id === messageId);
  if (wasLast) void client.invalidateQueries({ queryKey: queryKeys.conversations });
}

/** "Sohbeti temizle" mesajları yalnızca bu kullanıcıdan kaldırır; "Sohbeti sil" sohbeti listeden de kaldırır. */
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
    // Temizleme sırasında gelen bir mesaj kaybolmasın.
    void client.invalidateQueries({ queryKey });
  }
  void refetchIfInFlight(client, queryKeys.conversations);
}

/** Bir kullanıcının adı değişince görünen her yeri günceller. */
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
        // Okunan noktadan sonra mesaj geldiyse sayaç sıfırlanmasın.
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
