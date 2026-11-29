"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { X } from "lucide-react";
import { type FormEvent, useState } from "react";
import { api } from "@/lib/api-client";
import { queryKeys } from "@/lib/chat-cache";
import type { ChatMessage, PublicUser, ReportReason } from "@/lib/types";
import { REPORT_EVIDENCE_MAX } from "@/lib/validation";
import { ModalDialog } from "./modal-dialog";
import { t } from "@/lib/i18n";

const REASONS: ReportReason[] = ["spam", "harassment", "inappropriate", "impersonation", "other"];

export type ReportTarget = { user: Pick<PublicUser, "id" | "displayName">; conversationId?: string };

export function ReportDialog({
  target,
  messages,
  onClose,
}: {
  target: ReportTarget | null;
  /** Messages decrypted on this device; evidence is picked only from those sent by the reported user. */
  messages: ChatMessage[];
  onClose: () => void;
}) {
  return (
    <ModalDialog open={Boolean(target)} onClose={onClose} labelledBy="report-title">
      {target && <ReportForm target={target} messages={messages} onClose={onClose} />}
    </ModalDialog>
  );
}

function ReportForm({ target, messages, onClose }: { target: ReportTarget; messages: ChatMessage[]; onClose: () => void }) {
  const client = useQueryClient();
  const [reason, setReason] = useState<ReportReason>("spam");
  const [note, setNote] = useState("");
  const [includeMessages, setIncludeMessages] = useState(true);
  const [block, setBlock] = useState(true);
  const [done, setDone] = useState(false);

  const evidence = messages
    .filter((m) => m.senderId === target.user.id && m.security === "encrypted" && m.body)
    .slice(-REPORT_EVIDENCE_MAX)
    .map((m) => ({ messageId: m.id, senderId: m.senderId, text: m.body, createdAt: m.createdAt }));

  const send = useMutation({
    mutationFn: () =>
      api.report({
        userId: target.user.id,
        conversationId: target.conversationId,
        reason,
        note: note.trim() || undefined,
        evidence: includeMessages && evidence.length > 0 ? evidence : undefined,
        block,
      }),
    onSuccess: () => {
      if (block) void client.invalidateQueries({ queryKey: queryKeys.blocks });
      setDone(true);
    },
  });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!send.isPending) send.mutate();
  };

  if (done) {
    return (
      <div className="dialog__form">
        <h2 className="dialog__title" id="report-title">
          {t.report.doneTitle}
        </h2>
        <p className="muted small">
          {block ? t.report.doneBlocked(target.user.displayName) : ""}{t.report.doneBody}
        </p>
        <button type="button" className="btn btn--primary btn--block" onClick={onClose}>
          {t.common.ok}
        </button>
      </div>
    );
  }

  return (
    <form className="dialog__form" onSubmit={onSubmit}>
      <div className="dialog__head">
        <h2 className="dialog__title" id="report-title">
          {t.report.title(target.user.displayName)}
        </h2>
        <button type="button" className="icon-btn" aria-label={t.common.close} onClick={onClose}>
          <X size={20} aria-hidden="true" />
        </button>
      </div>

      <fieldset className="choice-list">
        <legend className="field__label">{t.report.reason}</legend>
        {REASONS.map((value) => (
          <label className="choice" key={value}>
            <input
              type="radio"
              name="reason"
              value={value}
              checked={reason === value}
              onChange={() => setReason(value)}
            />
            {t.report.reasons[value]}
          </label>
        ))}
      </fieldset>

      <label className="field">
        <span className="field__label">{t.report.note}</span>
        <textarea className="input input--area" rows={3} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>

      <label className="choice">
        <input
          type="checkbox"
          checked={includeMessages && evidence.length > 0}
          disabled={evidence.length === 0}
          onChange={(e) => setIncludeMessages(e.target.checked)}
        />
        <span>
          {t.report.includeMessages(evidence.length)}
          <span className="field__hint" style={{ display: "block" }}>
            {evidence.length > 0
              ? t.report.includeHint
              : t.report.noEvidence}
          </span>
        </span>
      </label>

      <label className="choice">
        <input type="checkbox" checked={block} onChange={(e) => setBlock(e.target.checked)} />
        {t.report.alsoBlock}
      </label>

      {send.error && (
        <p className="form-error" role="alert">
          {send.error.message}
        </p>
      )}
      <button className="btn btn--danger btn--block" disabled={send.isPending}>
        {t.report.submit}
      </button>
    </form>
  );
}
