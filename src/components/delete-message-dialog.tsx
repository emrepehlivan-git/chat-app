"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { applyMessageDeleted, applyMessageHidden } from "@/lib/chat-cache";
import { getSocket } from "@/lib/socket-client";
import type { ChatMessage, DeleteScope } from "@/lib/types";
import { DELETE_FOR_EVERYONE_WINDOW_MS } from "@/lib/validation";
import { ModalDialog } from "./modal-dialog";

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
        .catch(() => ({ ok: false as const, error: "Bağlantı kurulamadı. Tekrar deneyin." }));
      if (!result.ok) throw new Error(result.error);
      return scope;
    },
    onSuccess: (scope) => {
      if (scope === "me") applyMessageHidden(client, ref);
      else applyMessageDeleted(client, ref);
      onClose();
    },
  });

  // Sunucu da aynı süreyi denetler; bu yalnızca seçeneğin gösterilip gösterilmeyeceğini belirler.
  const canDeleteForEveryone =
    message.senderId === myId &&
    message.security !== "deleted" &&
    Date.now() - new Date(message.createdAt).getTime() < DELETE_FOR_EVERYONE_WINDOW_MS;

  return (
    <div className="dialog__form">
      <h2 className="dialog__title" id="delete-message-title">
        Mesaj silinsin mi?
      </h2>
      <p className="muted small">
        {canDeleteForEveryone
          ? "Herkesten silerseniz içerik sunucudan da kalkar, sohbette yalnızca silindiği görünür. Karşı taraf daha önce kaydettiyse o kopyalar silinmez."
          : "Mesaj yalnızca sizin görünümünüzden kalkar. Diğer üyeler görmeye devam eder."}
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
            Herkesten sil
          </button>
        )}
        <button
          type="button"
          className="btn btn--secondary btn--block"
          disabled={remove.isPending}
          onClick={() => remove.mutate("me")}
        >
          Benden sil
        </button>
        <button type="button" className="btn btn--block" disabled={remove.isPending} onClick={onClose}>
          Vazgeç
        </button>
      </div>
    </div>
  );
}
