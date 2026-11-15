"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { X } from "lucide-react";
import { useRouter } from "next/navigation";
import { type FormEvent, useMemo, useState } from "react";
import { queryKeys } from "@/lib/chat-cache";
import { fetchConversations } from "@/lib/e2e/session";
import { conversationTitle, messagePreview } from "@/lib/format";
import { conversationMatches } from "@/lib/search";
import type { ChatMessage } from "@/lib/types";
import { FORWARD_TARGET_MAX } from "@/lib/validation";
import { Avatar } from "./avatar";
import { ModalDialog } from "./modal-dialog";

export function ForwardDialog({
  message,
  myId,
  onForward,
  onClose,
}: {
  message: ChatMessage | null;
  myId: string;
  onForward: (conversationId: string, message: ChatMessage) => Promise<boolean>;
  onClose: () => void;
}) {
  return (
    <ModalDialog open={Boolean(message)} onClose={onClose} labelledBy="forward-title" tall>
      {message && <ForwardForm message={message} myId={myId} onForward={onForward} onClose={onClose} />}
    </ModalDialog>
  );
}

function ForwardForm({
  message,
  myId,
  onForward,
  onClose,
}: {
  message: ChatMessage;
  myId: string;
  onForward: (conversationId: string, message: ChatMessage) => Promise<boolean>;
  onClose: () => void;
}) {
  const router = useRouter();
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [failedCount, setFailedCount] = useState(0);
  const term = search.trim().normalize("NFC");

  const { data: conversations } = useQuery({
    queryKey: queryKeys.conversations,
    queryFn: fetchConversations,
  });
  const visible = useMemo(
    () => conversations?.filter((c) => conversationMatches(c, myId, term)),
    [conversations, myId, term],
  );

  const forward = useMutation({
    mutationFn: async () => {
      const targets = [...selected];
      const results = await Promise.all(targets.map((id) => onForward(id, message)));
      return { targets, failed: results.filter((ok) => !ok).length };
    },
    onSuccess: ({ targets, failed }) => {
      if (failed > 0) {
        setFailedCount(failed);
        return;
      }
      onClose();
      if (targets.length === 1) router.push(`/chat/${targets[0]}`);
    },
  });

  const toggle = (id: string) => {
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(id) && next.size < FORWARD_TARGET_MAX) next.add(id);
      return next;
    });
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (selected.size > 0 && !forward.isPending) forward.mutate();
  };

  const closeButton = (
    <button type="button" className="icon-btn" aria-label="Pencereyi kapat" onClick={onClose}>
      <X size={20} aria-hidden="true" />
    </button>
  );

  // Tekrar göndermek başarılı sohbetlerde çift mesaj oluşturur; yeniden deneme o sohbetin içindedir.
  if (failedCount > 0) {
    return (
      <div className="dialog__form">
        <div className="dialog__head">
          <h2 className="dialog__title" id="forward-title">
            Mesaj iletilemedi
          </h2>
          {closeButton}
        </div>
        <p className="form-error" role="alert">
          {selected.size} sohbetten {failedCount} tanesine iletilemedi. O sohbetlerde “Tekrar gönder” ile yeniden
          deneyebilirsiniz.
        </p>
        <button type="button" className="btn btn--secondary btn--block" onClick={onClose}>
          Kapat
        </button>
      </div>
    );
  }

  return (
    <form className="dialog__form" onSubmit={onSubmit}>
      <div className="dialog__head">
        <h2 className="dialog__title" id="forward-title">
          Mesajı ilet
        </h2>
        {closeButton}
      </div>
      <p className="muted small truncate">{messagePreview(message)}</p>
      <label className="field">
        <span className="field__label">Sohbet arayın</span>
        <input
          className="input"
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Ad veya grup"
          autoFocus
        />
      </label>

      <div className="people">
        {visible?.length === 0 && <p className="muted">Bu aramayla eşleşen sohbet yok.</p>}
        {visible?.map((conversation) => {
          const title = conversationTitle(conversation, myId);
          const checked = selected.has(conversation.id);
          return (
            <label className="person" key={conversation.id}>
              <input
                type="checkbox"
                checked={checked}
                disabled={!checked && selected.size >= FORWARD_TARGET_MAX}
                onChange={() => toggle(conversation.id)}
              />
              <Avatar name={title} small />
              <span className="person__text truncate">{title}</span>
            </label>
          );
        })}
      </div>

      <button className="btn btn--primary btn--block" disabled={selected.size === 0 || forward.isPending}>
        {forward.isPending ? "İletiliyor…" : selected.size > 1 ? `${selected.size} sohbete ilet` : "İlet"}
      </button>
    </form>
  );
}
