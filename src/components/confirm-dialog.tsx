"use client";

import { useMutation } from "@tanstack/react-query";
import { ModalDialog } from "./modal-dialog";
import { t } from "@/lib/i18n";

export type ConfirmRequest = {
  title: string;
  body: string;
  action: string;
  danger?: boolean;
  onConfirm: () => Promise<unknown>;
};

/** One confirmation dialog for actions that cannot be undone or affect the other side. */
export function ConfirmDialog({ request, onClose }: { request: ConfirmRequest | null; onClose: () => void }) {
  return (
    <ModalDialog open={Boolean(request)} onClose={onClose} labelledBy="confirm-title">
      {request && <ConfirmForm request={request} onClose={onClose} />}
    </ModalDialog>
  );
}

function ConfirmForm({ request, onClose }: { request: ConfirmRequest; onClose: () => void }) {
  const run = useMutation({ mutationFn: request.onConfirm, onSuccess: onClose });
  return (
    <div className="dialog__form">
      <h2 className="dialog__title" id="confirm-title">
        {request.title}
      </h2>
      <p className="muted small">{request.body}</p>
      {run.error && (
        <p className="form-error" role="alert">
          {run.error.message}
        </p>
      )}
      <div className="dialog__stack">
        <button
          type="button"
          className={`btn btn--block ${request.danger ? "btn--danger" : "btn--primary"}`}
          disabled={run.isPending}
          onClick={() => run.mutate()}
        >
          {request.action}
        </button>
        <button type="button" className="btn btn--block" disabled={run.isPending} onClick={onClose}>
          {t.common.cancel}
        </button>
      </div>
    </div>
  );
}
