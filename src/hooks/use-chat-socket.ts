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
import { t } from "@/lib/i18n";

const TYPING_EXPIRY_MS = 5000;

/** Wires socket events into the TanStack Query cache and the Zustand store. */
export function useChatSocket(myId: string) {
  const client = useQueryClient();

  useEffect(() => {
    const socket = getSocket();
    const store = useChatStore.getState();
    const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
    let hasConnected = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let retryAttempt = 0;
    // Decryption is async; process messages in arrival order so the unread counter stays right.
    let decryptQueue: Promise<void> = Promise.resolve();

    const showNotification = (message: ChatMessage) => {
      const conversation = client
        .getQueryData<ConversationSummary[]>(queryKeys.conversations)
        ?.find((c) => c.id === message.conversationId);
      if (!conversation) return;
      const sender = conversation.members.find((m) => m.id === message.senderId)?.displayName ?? t.notifications.someone;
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
      // Fetch what was missed while disconnected. On the first connection the data is already fresh.
      if (hasConnected) {
        client.invalidateQueries({ queryKey: queryKeys.conversations });
        client.invalidateQueries({ queryKey: ["messages"] });
        client.invalidateQueries({ queryKey: queryKeys.memberKeys() });
      }
      hasConnected = true;
    };
    const onDisconnect = (reason: string) => {
      // The server only drops the connection when the session ends: sign-out, remote revocation, password change
      // or account deletion. The private key must not stay on this device; it returns from the backup on next sign-in.
      if (reason === "io server disconnect") {
        void closeSession(myId).finally(() => window.location.assign("/login"));
        return;
      }
      store.setConnection("disconnected");
    };
    // When the network drops, tell the user without waiting for the ping timeout (~45 s).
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
      // If the server rejected the connection in middleware (rate_limited, server_error), Socket.IO does not
      // retry by itself; socket.active becomes false. Reconnect manually with increasing delays.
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
          // Keys could not be fetched (e.g. network error); refetching the pages retries decryption too.
          client.invalidateQueries({ queryKey: queryKeys.conversations });
          client.invalidateQueries({ queryKey: queryKeys.messages(wire.conversationId) });
        }
      });
    });
    // A delete may target a message still being decrypted; wait in the same queue.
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
      // New contacts should enter the presence list.
      socket.emit("presence:sync");
    });
    socket.on("conversation:updated", ({ conversationId }) => {
      client.invalidateQueries({ queryKey: queryKeys.conversations });
      client.invalidateQueries({ queryKey: queryKeys.memberKeys(conversationId) });
      // A deleted account's messages may be gone as well.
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
      // Our key was reset on another device: this device's identity is invalid, go back to the lock screen.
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
        // If the "stopped typing" event never arrives (connection lost), the indicator must not get stuck.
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
