"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import {
  applyConversationCleared,
  applyConversationRemoved,
  applyMessageDeleted,
  applyMessageEdited,
  applyMessageHidden,
  applyMessageToConversations,
  applyReaction,
  applyRead,
  applyUserUpdate,
  insertMessage,
  queryKeys,
} from "@/lib/chat-cache";
import { closeSession, decryptWireMessage, forgetKeys, getActiveIdentity } from "@/lib/e2e/session";
import { conversationTitle, messagePreview } from "@/lib/format";
import { notifyMessage } from "@/lib/notifications";
import { getSocket } from "@/lib/socket-client";
import type { ChatMessage, ConversationSummary } from "@/lib/types";
import { useChatStore } from "@/stores/chat-store";

const TYPING_EXPIRY_MS = 5000;

/** Socket olaylarını TanStack Query önbelleğine ve Zustand deposuna bağlar. */
export function useChatSocket(myId: string) {
  const client = useQueryClient();

  useEffect(() => {
    const socket = getSocket();
    const store = useChatStore.getState();
    const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
    let hasConnected = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retryAttempt = 0;
    // Çözme eşzamansız; mesajlar geldikleri sırayla işlensin, okunmamış sayacı şaşmasın.
    let decryptQueue: Promise<void> = Promise.resolve();

    const showNotification = (message: ChatMessage) => {
      const conversation = client
        .getQueryData<ConversationSummary[]>(queryKeys.conversations)
        ?.find((c) => c.id === message.conversationId);
      if (!conversation) return;
      const sender = conversation.members.find((m) => m.id === message.senderId)?.displayName ?? "Biri";
      const preview = messagePreview(message);
      notifyMessage({
        conversationId: message.conversationId,
        title: conversationTitle(conversation, myId),
        text: conversation.type === "group" ? `${sender}: ${preview}` : preview,
      });
    };

    const clearTypingTimer = (key: string) => {
      const timer = typingTimers.get(key);
      if (timer) clearTimeout(timer);
      typingTimers.delete(key);
    };

    const onConnect = () => {
      retryAttempt = 0;
      store.setConnection("connected");
      // Kopukken kaçırılan mesajları getir. İlk bağlantıda veriler zaten yeni.
      if (hasConnected) {
        client.invalidateQueries({ queryKey: queryKeys.conversations });
        client.invalidateQueries({ queryKey: ["messages"] });
        client.invalidateQueries({ queryKey: queryKeys.memberKeys() });
      }
      hasConnected = true;
    };
    const onDisconnect = (reason: string) => {
      // Sunucu bağlantıyı yalnızca oturum kapanınca keser: çıkış, uzaktan oturum kapatma, şifre değişimi veya
      // hesap silme. Özel anahtar bu cihazda kalmasın; sonraki girişte yedekten geri gelir.
      if (reason === "io server disconnect") {
        void closeSession(myId).finally(() => window.location.assign("/login"));
        return;
      }
      store.setConnection("disconnected");
    };
    // Ağ kesildiğinde ping zaman aşımını (~45 sn) beklemeden kullanıcıya göster.
    const onOffline = () => store.setConnection("disconnected");
    const onOnline = () => {
      if (socket.connected) store.setConnection("connected");
    };
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);
    const onConnectError = (error: Error) => {
      if (error.message === "unauthorized") {
        window.location.assign("/login");
        return;
      }
      store.setConnection("disconnected");
      // Sunucu bağlantıyı middleware'de reddettiyse (rate_limited, server_error) Socket.IO kendiliğinden
      // yeniden denemez; socket.active false olur. Artan aralıklarla elle yeniden bağlan.
      if (!socket.active) {
        clearTimeout(retryTimer);
        const delay = Math.min(30_000, 1000 * 2 ** retryAttempt) * (0.5 + Math.random() / 2);
        retryAttempt += 1;
        retryTimer = setTimeout(() => socket.connect(), delay);
      }
    };

    socket.on("connect", onConnect);
    socket.on("disconnect", onDisconnect);
    socket.on("connect_error", onConnectError);

    socket.on("message:new", (wire) => {
      const key = `${wire.conversationId}:${wire.senderId}`;
      clearTypingTimer(key);
      store.setTyping(wire.conversationId, wire.senderId, false);

      decryptQueue = decryptQueue.then(async () => {
        try {
          const message = await decryptWireMessage(wire);
          void insertMessage(client, message).finally(() => {
            if (message.senderId === myId) store.removePending(message.conversationId, message.clientId);
          });
          if (!applyMessageToConversations(client, message, myId)) {
            client.invalidateQueries({ queryKey: queryKeys.conversations });
          }
          if (message.senderId !== myId) showNotification(message);
        } catch {
          // Anahtarlar alınamadı (ör. ağ hatası); sayfaları yeniden çekmek yeniden çözmeyi de dener.
          client.invalidateQueries({ queryKey: queryKeys.conversations });
          client.invalidateQueries({ queryKey: queryKeys.messages(wire.conversationId) });
        }
      });
    });
    // Silme, henüz çözülmekte olan bir mesajı da hedefleyebilir; aynı sırayı beklesin.
    socket.on("message:deleted", (payload) => {
      decryptQueue = decryptQueue.then(() => applyMessageDeleted(client, payload));
    });
    socket.on("message:hidden", (payload) => {
      decryptQueue = decryptQueue.then(() => applyMessageHidden(client, payload));
    });
    socket.on("message:edited", (wire) => {
      decryptQueue = decryptQueue.then(async () => {
        try {
          applyMessageEdited(client, await decryptWireMessage(wire));
        } catch {
          client.invalidateQueries({ queryKey: queryKeys.messages(wire.conversationId) });
        }
      });
    });
    socket.on("message:reaction", (payload) => {
      decryptQueue = decryptQueue.then(() => applyReaction(client, payload));
    });
    socket.on("conversation:new", () => {
      client.invalidateQueries({ queryKey: queryKeys.conversations });
      // Yeni kişiler çevrimiçi listesine girsin.
      socket.emit("presence:sync");
    });
    socket.on("conversation:updated", ({ conversationId }) => {
      client.invalidateQueries({ queryKey: queryKeys.conversations });
      client.invalidateQueries({ queryKey: queryKeys.memberKeys(conversationId) });
      // Silinen bir hesabın mesajları da gitmiş olabilir.
      client.invalidateQueries({ queryKey: queryKeys.messages(conversationId) });
      socket.emit("presence:sync");
    });
    socket.on("conversation:removed", ({ conversationId }) => {
      decryptQueue = decryptQueue.then(() => applyConversationRemoved(client, conversationId));
      socket.emit("presence:sync");
    });
    socket.on("blocks:updated", () => {
      client.invalidateQueries({ queryKey: queryKeys.blocks });
    });
    socket.on("conversation:cleared", (payload) => {
      decryptQueue = decryptQueue.then(() => applyConversationCleared(client, payload));
    });
    socket.on("conversation:read", (payload) => applyRead(client, payload, myId));
    socket.on("user:updated", (user) => applyUserUpdate(client, user));
    socket.on("keys:updated", ({ userId, keyId }) => {
      // Anahtarımız başka bir cihazda sıfırlandı: bu cihazdaki kimlik artık geçersiz, kilit ekranına dön.
      if (userId === myId) {
        if (getActiveIdentity()?.keyId !== keyId) window.location.reload();
        return;
      }
      forgetKeys(userId);
      client.invalidateQueries({ queryKey: queryKeys.memberKeys() });
    });
    socket.on("presence:snapshot", store.setOnlineUsers);
    socket.on("presence:update", ({ userId, online }) => store.setUserOnline(userId, online));
    socket.on("typing", ({ conversationId, userId, isTyping }) => {
      const key = `${conversationId}:${userId}`;
      clearTypingTimer(key);
      store.setTyping(conversationId, userId, isTyping);
      if (isTyping) {
        // "Yazmayı bıraktı" olayı hiç gelmezse (bağlantı koptu) gösterge takılı kalmasın.
        typingTimers.set(
          key,
          setTimeout(() => {
            typingTimers.delete(key);
            store.setTyping(conversationId, userId, false);
          }, TYPING_EXPIRY_MS),
        );
      }
    });

    socket.connect();

    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      socket.removeAllListeners();
      socket.disconnect();
      typingTimers.forEach(clearTimeout);
      clearTimeout(retryTimer);
    };
  }, [client, myId]);
}
