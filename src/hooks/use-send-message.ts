"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { reuploadAttachment, uploadFile } from "@/lib/attachments";
import { ApiError } from "@/lib/api-client";
import { t } from "@/lib/i18n";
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

// Encryption is async; messages typed in a row must reach the server in the order they were written.
let encryptQueue: Promise<unknown> = Promise.resolve();

// Uploads completed before a retry must not be repeated.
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
  error instanceof KeysBlockedError || error instanceof ApiError ? error.message : t.chat.sendFailed;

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

  /** Resolves true once the message is saved, false when it fails and falls back to "retry". */
  const emit = useCallback(
    async (message: PendingMessage): Promise<boolean> => {
      const { conversationId, clientId, body, forwarded, replyTo } = message;
      const store = useChatStore.getState();
      const memberIds = memberIdsOf(client, conversationId);

      try {
        // Text messages do not wait here: their typing order enters the encryption queue synchronously.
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
        // If someone just changed their key or the member list is stale, the cache is wrong: retry once for
        // the members the server reported, with fresh keys.
        if (!result.ok && result.code === "stale_keys") {
          if (result.memberIds) void client.invalidateQueries({ queryKey: queryKeys.conversations });
          result = await emitEnvelope(await encrypt(true, result.memberIds ?? memberIds));
        }
        if (!result.ok) {
          // If the server rejected the attachments, upload them again from scratch on retry.
          uploads.delete(clientId);
          store.markPendingFailed(conversationId, clientId, result.error);
          return false;
        }
        uploads.delete(clientId);
        const saved = await decryptWireMessage(result.message);
        applyMessageToConversations(client, saved, myId);
        // Removing the pending copy before the message is in the cache would make the bubble blink.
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

  /** Decrypted content is re-encrypted for the target conversation's members. */
  const forward = useCallback(
    (conversationId: string, source: ChatMessage) =>
      send(conversationId, { body: source.body, attachments: source.attachments, forwarded: true }),
    [send],
  );

  // Resent with the same clientId; the server does not create a duplicate.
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
   * Replaces the text. The content is re-encrypted with the same clientId (the signature depends on it);
   * attachments, the forwarded label and the reply quote are kept. Returns an error message, or null on success.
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
      // Later joiners do not see the old message; on the first attempt the server reports who can.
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
        return error instanceof KeysBlockedError ? error.message : t.chat.editFailedNetwork;
      }
    },
    [client],
  );

  return { send, forward, retry, discard, edit };
}
