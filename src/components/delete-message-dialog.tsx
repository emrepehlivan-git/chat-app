"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { applyMessageDeleted, applyMessageHidden } from "@/lib/chat-cache";
import { getSocket } from "@/lib/socket-client";
import type { ChatMessage, DeleteScope } from "@/lib/types";
import { DELETE_FOR_EVERYONE_WINDOW_MS } from "@/lib/validation";
import { ModalDialog } from "./modal-dialog";
import { t } from "@/lib/i18n";

const ACK_TIMEOUT_MS = 10_000;

export function DeleteMessageDialog({
  message,
  myId,
  onClose,
}: {
  message: ChatMessage | null;
  myId: string;
  onClose: () => void;
}) {
  return (
    <ModalDialog open={Boolean(message)} onClose={onClose} labelledBy="delete-message-title">
      {message && <DeleteForm message={message} myId={myId} onClose={onClose} />}
    </ModalDialog>
  );
}

function DeleteForm({ message, myId, onClose }: { message: ChatMessage; myId: string; onClose: () => void }) {
  const client = useQueryClient();
  const ref = { conversationId: message.conversationId, messageId: message.id };

  const remove = useMutation({
    mutationFn: async (scope: DeleteScope) => {
      const result = await getSocket()
        .timeout(ACK_TIMEOUT_MS)
        .emitWithAck("message:delete", { messageId: message.id, scope })
        .catch(() => ({ ok: false as const, error: t.connection.failed }));
      if (!result.ok) throw new Error(result.error);
      return scope;
    },
    onSuccess: (scope) => {
      if (scope === "me") applyMessageHidden(client, ref);
      else applyMessageDeleted(client, ref);
      onClose();
    },
  });

  // The server enforces the same window; this only decides whether the option is shown.
  const [openedAt] = useState(() => Date.now());
  const canDeleteForEveryone =
    message.senderId === myId &&
    message.security !== "deleted" &&
    openedAt - new Date(message.createdAt).getTime() < DELETE_FOR_EVERYONE_WINDOW_MS;

  return (
    <div className="dialog__form">
      <h2 className="dialog__title" id="delete-message-title">
        {t.deleteMessage.title}
      </h2>
      <p className="muted small">
        {canDeleteForEveryone
          ? t.deleteMessage.everyoneBody
          : t.deleteMessage.meBody}
      </p>
      {remove.error && (
        <p className="form-error" role="alert">
          {remove.error.message}
        </p>
      )}
      <div className="dialog__stack">
        {canDeleteForEveryone && (
          <button
            type="button"
            className="btn btn--primary btn--block"
            disabled={remove.isPending}
            onClick={() => remove.mutate("everyone")}
          >
            {t.deleteMessage.forEveryone}
          </button>
        )}
        <button
          type="button"
          className="btn btn--secondary btn--block"
          disabled={remove.isPending}
          onClick={() => remove.mutate("me")}
        >
          {t.deleteMessage.forMe}
        </button>
        <button type="button" className="btn btn--block" disabled={remove.isPending} onClick={onClose}>
          {t.common.cancel}
        </button>
      </div>
    </div>
  );
}
