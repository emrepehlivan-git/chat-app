"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ShieldCheck, X } from "lucide-react";
import { queryKeys } from "@/lib/chat-cache";
import { type MemberKeyState, setVerified } from "@/lib/e2e/session";
import type { ConversationSummary } from "@/lib/types";
import { Avatar } from "./avatar";
import { ModalDialog } from "./modal-dialog";
import { t } from "@/lib/i18n";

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
            {t.security.title}
          </h2>
          <button type="button" className="icon-btn" aria-label={t.common.close} onClick={onClose}>
            <X size={20} aria-hidden="true" />
          </button>
        </div>
        <p className="muted small">{t.security.body}</p>
        <div className="security__list">
          {!states && <p className="muted">{t.security.loading}</p>}
          {states?.map((state) => (
            <MemberRow
              key={state.userId}
              state={state}
              name={conversation.members.find((m) => m.id === state.userId)?.displayName ?? t.security.memberFallback}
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
            {t.security.verified}
          </span>
        )}
      </div>

      {state.status === "missing" && (
        <p className="muted small">{t.security.missing}</p>
      )}
      {state.safetyNumber && <code className="security__number">{state.safetyNumber}</code>}
      {state.status !== "missing" && (
        <button className="btn btn--secondary btn--sm" disabled={update.isPending} onClick={() => update.mutate(!verified)}>
          {verified ? t.security.unverify : t.security.markVerified}
        </button>
      )}
    </section>
  );
}
