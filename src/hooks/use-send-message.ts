"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { reuploadAttachment, uploadFile } from "@/lib/attachments";
import { ApiError } from "@/lib/api-client";
import { applyMessageEdited, applyMessageToConversations, insertMessage, queryKeys } from "@/lib/chat-cache";
import { decryptWireMessage, encryptForConversation, KeysBlockedError } from "@/lib/e2e/session";
import { newClientId } from "@/lib/format";
import { getSocket } from "@/lib/socket-client";
import type {
  Attachment,
  ChatMessage,
  ConversationSummary,
  MessageContent,
  MessageEnvelope,
  ReplyRef,
  SendAck,
} from "@/lib/types";
import { type OutgoingAttachment, type PendingMessage, useChatStore } from "@/stores/chat-store";

const ACK_TIMEOUT_MS = 10_000;

// Şifreleme eşzamansız; art arda yazılan mesajlar sunucuya yazıldıkları sırayla gitsin.
let encryptQueue: Promise<unknown> = Promise.resolve();

// Yeniden denemede tamamlanan yüklemeler tekrarlanmasın.
const uploads = new Map<string, Promise<Attachment[]>>();

function uploadAll(message: PendingMessage) {
  const { clientId, conversationId } = message;
  const existing = uploads.get(clientId);
  if (existing) return existing;

  const sources = message.attachments;
  const total = sources.reduce((sum, source) => sum + source.size, 0) || 1;
  const store = useChatStore.getState();
  const task = (async () => {
    const done: Attachment[] = [];
    let finishedBytes = 0;
    for (const source of sources) {
      const onProgress = (fraction: number) =>
        store.setPendingProgress(conversationId, clientId, (finishedBytes + fraction * source.size) / total);
      done.push(
        source instanceof File
          ? await uploadFile(conversationId, source, onProgress)
          : await reuploadAttachment(conversationId, source, onProgress),
      );
      finishedBytes += source.size;
    }
    return done;
  })();
  uploads.set(clientId, task);
  task.catch(() => uploads.delete(clientId));
  return task;
}

const errorText = (error: unknown) =>
  error instanceof KeysBlockedError || error instanceof ApiError ? error.message : "Gönderilemedi.";

export type OutgoingMessage = {
  body: string;
  attachments?: OutgoingAttachment[];
  forwarded?: boolean;
  replyTo?: ReplyRef;
};

const memberIdsOf = (client: ReturnType<typeof useQueryClient>, conversationId: string) =>
  client
    .getQueryData<ConversationSummary[]>(queryKeys.conversations)
    ?.find((c) => c.id === conversationId)
    ?.members.map((m) => m.id) ?? [];

export function useSendMessage(myId: string) {
  const client = useQueryClient();

  /** Mesaj kaydedilince true, başarısız olup "Tekrar gönder" durumuna düşünce false döner. */
  const emit = useCallback(
    async (message: PendingMessage): Promise<boolean> => {
      const { conversationId, clientId, body, forwarded, replyTo } = message;
      const store = useChatStore.getState();
      const memberIds = memberIdsOf(client, conversationId);

      try {
        // Metin mesajı burada beklemez: yazılış sırası şifreleme kuyruğuna eşzamanlı olarak girer.
        const attachments = message.attachments.length > 0 ? await uploadAll(message) : [];
        const content: MessageContent = { text: body, forwarded, attachments, ...(replyTo ? { replyTo } : {}) };
        const attachmentIds = attachments.map((a) => a.id);

        const encrypt = (force: boolean, recipients = memberIds) =>
          encryptForConversation(conversationId, recipients, clientId, content, force);
        const emitEnvelope = (envelope: MessageEnvelope): Promise<SendAck> =>
          getSocket()
            .timeout(ACK_TIMEOUT_MS)
            .emitWithAck("message:send", { conversationId, clientId, envelope, attachmentIds });

        const encrypted = encryptQueue.then(() => encrypt(false));
        encryptQueue = encrypted.catch(() => undefined);

        let result = await emitEnvelope(await encrypted);
        // Kişi anahtarını yeni değiştirdiyse veya üye listesi eskiyse önbellek yanlıştır: sunucunun bildirdiği
        // üyelere, güncel anahtarlarla bir kez daha dene.
        if (!result.ok && result.code === "stale_keys") {
          if (result.memberIds) void client.invalidateQueries({ queryKey: queryKeys.conversations });
          result = await emitEnvelope(await encrypt(true, result.memberIds ?? memberIds));
        }
        if (!result.ok) {
          // Sunucu ekleri kabul etmediyse yeniden denemede baştan yüklensin.
          uploads.delete(clientId);
          store.markPendingFailed(conversationId, clientId, result.error);
          return false;
        }
        uploads.delete(clientId);
        const saved = await decryptWireMessage(result.message);
        applyMessageToConversations(client, saved, myId);
        // Mesaj önbelleğe girmeden bekleyen kopya kaldırılırsa balon bir an kaybolur.
        void insertMessage(client, saved).finally(() => store.removePending(conversationId, clientId));
        return true;
      } catch (error) {
        store.markPendingFailed(conversationId, clientId, errorText(error));
        return false;
      }
    },
    [client, myId],
  );

  const send = useCallback(
    (conversationId: string, outgoing: OutgoingMessage) => {
      const message: PendingMessage = {
        clientId: newClientId(),
        conversationId,
        body: outgoing.body,
        attachments: outgoing.attachments ?? [],
        forwarded: outgoing.forwarded ?? false,
        replyTo: outgoing.replyTo,
        createdAt: new Date().toISOString(),
        failed: false,
      };
      useChatStore.getState().addPending(message);
      return emit(message);
    },
    [emit],
  );

  /** Şifresi çözülmüş içerik hedef sohbetin üyeleri için yeniden şifrelenir. */
  const forward = useCallback(
    (conversationId: string, source: ChatMessage) =>
      send(conversationId, { body: source.body, attachments: source.attachments, forwarded: true }),
    [send],
  );

  // Aynı clientId ile tekrar gönderilir; sunucu çift kayıt oluşturmaz.
  const retry = useCallback(
    (message: PendingMessage) => {
      useChatStore.getState().retryPending(message.conversationId, message.clientId);
      return emit(message);
    },
    [emit],
  );

  const discard = useCallback((message: PendingMessage) => {
    uploads.delete(message.clientId);
    useChatStore.getState().removePending(message.conversationId, message.clientId);
  }, []);

  /**
   * Metni değiştirir. İçerik aynı clientId ile yeniden şifrelenir (imza buna bağlıdır); ekler, iletildi
   * etiketi ve yanıt alıntısı korunur. Hata metni döner, başarıda null.
   */
  const edit = useCallback(
    async (message: ChatMessage, text: string): Promise<string | null> => {
      const memberIds = memberIdsOf(client, message.conversationId);
      const content: MessageContent = {
        text,
        forwarded: message.forwarded,
        attachments: message.attachments,
        ...(message.replyTo ? { replyTo: message.replyTo } : {}),
        edited: true,
      };
      // Sonradan katılan üyeler eski mesajı görmez; sunucu ilk denemede mesajı görebilen kişileri bildirir.
      const emitEdit = async (force: boolean, recipients = memberIds): Promise<SendAck> => {
        const envelope = await encryptForConversation(message.conversationId, recipients, message.clientId, content, force);
        return getSocket().timeout(ACK_TIMEOUT_MS).emitWithAck("message:edit", { messageId: message.id, envelope });
      };
      try {
        let result = await emitEdit(false);
        if (!result.ok && result.code === "stale_keys") result = await emitEdit(true, result.memberIds ?? memberIds);
        if (!result.ok) return result.error;
        applyMessageEdited(client, await decryptWireMessage(result.message));
        return null;
      } catch (error) {
        return error instanceof KeysBlockedError ? error.message : "Mesaj düzenlenemedi. Bağlantınızı kontrol edin.";
      }
    },
    [client],
  );

  return { send, forward, retry, discard, edit };
}
