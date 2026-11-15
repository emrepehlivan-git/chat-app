"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck, X } from "lucide-react";
import { queryKeys } from "@/lib/chat-cache";
import { type MemberKeyState, setVerified } from "@/lib/e2e/session";
import type { ConversationSummary } from "@/lib/types";
import { Avatar } from "./avatar";
import { ModalDialog } from "./modal-dialog";

export function SecurityDialog({
  open,
  onClose,
  conversation,
  states,
}: {
  open: boolean;
  onClose: () => void;
  conversation: ConversationSummary;
  states: MemberKeyState[] | undefined;
}) {
  return (
    <ModalDialog open={open} onClose={onClose} labelledBy="security-title" tall>
      <div className="dialog__form">
        <div className="dialog__head">
          <h2 className="dialog__title" id="security-title">
            Uçtan uca şifreli
          </h2>
          <button type="button" className="icon-btn" aria-label="Pencereyi kapat" onClick={onClose}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <p className="muted small">
          Mesajlarınızı bu sohbetin dışındaki hiç kimse okuyamaz. Dilerseniz güvenlik kodunu kişiyle karşılaştırarak
          ek doğrulama yapabilirsiniz; iki tarafta da aynı olmalı.
        </p>
        <div className="security__list">
          {!states && <p className="muted">Yükleniyor…</p>}
          {states?.map((state) => (
            <MemberRow
              key={state.userId}
              state={state}
              name={conversation.members.find((m) => m.id === state.userId)?.displayName ?? "Üye"}
            />
          ))}
        </div>
      </div>
    </ModalDialog>
  );
}

function MemberRow({ state, name }: { state: MemberKeyState; name: string }) {
  const client = useQueryClient();
  const update = useMutation({
    mutationFn: (verified: boolean) => setVerified(state.userId, verified),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.memberKeys() }),
  });
  const verified = state.status === "verified";

  return (
    <section className="security__member">
      <div className="security__who">
        <Avatar name={name} small />
        <span className="truncate" style={{ flex: 1 }}>
          {name}
        </span>
        {verified && (
          <span className="security__status security__status--ok">
            <ShieldCheck size={16} aria-hidden="true" />
            Doğrulandı
          </span>
        )}
      </div>

      {state.status === "missing" && (
        <p className="muted small">Henüz şifrelemeyi etkinleştirmedi. Hesabına bir kez giriş yapması yeterli.</p>
      )}
      {state.safetyNumber && <code className="security__number">{state.safetyNumber}</code>}
      {state.status !== "missing" && (
        <button className="btn btn--secondary btn--sm" disabled={update.isPending} onClick={() => update.mutate(!verified)}>
          {verified ? "Doğrulamayı kaldır" : "Kod aynı, doğrulandı olarak işaretle"}
        </button>
      )}
    </section>
  );
}
