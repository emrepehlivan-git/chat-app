"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { applyConversationCleared } from "@/lib/chat-cache";
import { getSocket } from "@/lib/socket-client";
import { ModalDialog } from "./modal-dialog";

const ACK_TIMEOUT_MS = 10_000;

export type ClearMode = "clear" | "delete";

const copy = {
  clear: {
    title: "Sohbet temizlensin mi?",
    body: "Bu sohbetteki tüm mesajlar yalnızca sizin cihazlarınızdan silinir. Sohbet listede kalır, diğer üyeler mesajları görmeye devam eder.",
    action: "Sohbeti temizle",
  },
  delete: {
    title: "Sohbet silinsin mi?",
    body: "Sohbet listenizden kalkar ve mesajları yalnızca sizin cihazlarınızdan silinir. Diğer üyeler görmeye devam eder. Yeni bir mesaj gelirse sohbet yalnızca yeni mesajlarla geri döner.",
    action: "Sohbeti sil",
  },
};

export function ClearConversationDialog({
  conversationId,
  mode,
  onClose,
}: {
  conversationId: string;
  mode: ClearMode | null;
  onClose: () => void;
}) {
  return (
    <ModalDialog open={Boolean(mode)} onClose={onClose} labelledBy="clear-conversation-title">
      {mode && <ClearForm conversationId={conversationId} mode={mode} onClose={onClose} />}
    </ModalDialog>
  );
}

function ClearForm({ conversationId, mode, onClose }: { conversationId: string; mode: ClearMode; onClose: () => void }) {
  const client = useQueryClient();
  const router = useRouter();
  const text = copy[mode];
  const hidden = mode === "delete";

  const clear = useMutation({
    mutationFn: async () => {
      const result = await getSocket()
        .timeout(ACK_TIMEOUT_MS)
        .emitWithAck("conversation:clear", { conversationId, hidden })
        .catch(() => ({ ok: false as const, error: "Bağlantı kurulamadı. Tekrar deneyin." }));
      if (!result.ok) throw new Error(result.error);
    },
    onSuccess: () => {
      onClose();
      if (hidden) router.replace("/chat");
      applyConversationCleared(client, { conversationId, hidden });
    },
  });

  return (
    <div className="dialog__form">
      <h2 className="dialog__title" id="clear-conversation-title">
        {text.title}
      </h2>
      <p className="muted small">{text.body}</p>
      {clear.error && (
        <p className="form-error" role="alert">
          {clear.error.message}
        </p>
      )}
      <div className="dialog__stack">
        <button
          type="button"
          className="btn btn--primary btn--block"
          disabled={clear.isPending}
          onClick={() => clear.mutate()}
        >
          {text.action}
        </button>
        <button type="button" className="btn btn--block" disabled={clear.isPending} onClick={onClose}>
          Vazgeç
        </button>
      </div>
    </div>
  );
}
