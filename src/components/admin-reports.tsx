"use client";

import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { type FormEvent, useState } from "react";
import { api } from "@/lib/api-client";
import { queryKeys } from "@/lib/chat-cache";
import { LOCALE, t } from "@/lib/i18n";
import type { AdminReport } from "@/lib/types";
import { Avatar } from "./avatar";
import { type ConfirmRequest, ConfirmDialog } from "./confirm-dialog";
import { ModalDialog } from "./modal-dialog";

type Status = "open" | "resolved";
type Target = NonNullable<AdminReport["reported"]>;

const dateTime = new Intl.DateTimeFormat(LOCALE, { dateStyle: "medium", timeStyle: "short" });
const formatDate = (iso: string) => dateTime.format(new Date(iso));

export function AdminReports() {
  const [status, setStatus] = useState<Status>("open");
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [deleting, setDeleting] = useState<Target | null>(null);
  const client = useQueryClient();

  const reports = useInfiniteQuery({
    queryKey: queryKeys.adminReports(status),
    queryFn: ({ pageParam }) => api.adminReports(status, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const refresh = () => client.invalidateQueries({ queryKey: ["admin-reports"] });
  const items = reports.data?.pages.flatMap((page) => page.reports) ?? [];

  const actions = {
    setResolved: (report: AdminReport, resolved: boolean) => api.adminSetResolved(report.id, resolved).then(refresh),
    ban: (user: Target) =>
      setConfirm({
        title: t.admin.banTitle(user.displayName),
        body: t.admin.banBody,
        action: t.admin.ban,
        danger: true,
        onConfirm: () => api.adminSetBanned(user.id, true).then(refresh),
      }),
    unban: (user: Target) =>
      setConfirm({
        title: t.admin.unbanTitle(user.displayName),
        body: t.admin.unbanBody,
        action: t.admin.unban,
        onConfirm: () => api.adminSetBanned(user.id, false).then(refresh),
      }),
    remove: (user: Target) => setDeleting(user),
  };

  return (
    <div className="admin">
      <main className="admin__panel">
        <header className="admin__head">
          <Link className="btn btn--secondary btn--sm" href="/chat">
            <ArrowLeft size={16} aria-hidden="true" />
            {t.admin.backToChat}
          </Link>
          <h1 className="admin__title">{t.admin.title}</h1>
          <div className="admin__tabs" role="tablist" aria-label={t.admin.title}>
            {(["open", "resolved"] as const).map((value) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={status === value}
                className="admin__tab"
                onClick={() => setStatus(value)}
              >
                {t.admin.tabs[value]}
              </button>
            ))}
          </div>
        </header>

        {reports.isPending && <p className="muted">{t.admin.loading}</p>}
        {reports.isError && (
          <p className="form-error" role="alert">
            {t.admin.loadFailed}
          </p>
        )}
        {reports.isSuccess && items.length === 0 && (
          <p className="muted">{status === "open" ? t.admin.emptyOpen : t.admin.emptyResolved}</p>
        )}

        <ul className="admin__list">
          {items.map((report) => (
            <ReportCard key={report.id} report={report} actions={actions} />
          ))}
        </ul>

        {reports.hasNextPage && (
          <button
            type="button"
            className="btn btn--secondary"
            disabled={reports.isFetchingNextPage}
            onClick={() => reports.fetchNextPage()}
          >
            {t.admin.loadMore}
          </button>
        )}
      </main>
      <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} />
      <DeleteUserDialog user={deleting} onClose={() => setDeleting(null)} onDeleted={refresh} />
    </div>
  );
}

type Actions = {
  setResolved: (report: AdminReport, resolved: boolean) => Promise<unknown>;
  ban: (user: Target) => void;
  unban: (user: Target) => void;
  remove: (user: Target) => void;
};

function ReportCard({ report, actions }: { report: AdminReport; actions: Actions }) {
  const toggle = useMutation({ mutationFn: () => actions.setResolved(report, !report.resolvedAt) });
  const target = report.reported;

  return (
    <li className="admin-report" data-testid="admin-report">
      <div className="admin-report__meta">
        <span className="role-badge admin-report__reason">{t.report.reasons[report.reason]}</span>
        <span className="muted small">{formatDate(report.createdAt)}</span>
      </div>

      <div className="admin-report__people">
        <Person label={t.admin.reporter} user={report.reporter} />
        <Person label={t.admin.reported} user={target}>
          {target?.isAdmin && <span className="role-badge">{t.admin.adminBadge}</span>}
          {target?.bannedAt && <span className="role-badge admin-report__banned">{t.admin.banned}</span>}
          {target && target.openReports > 0 && (
            <span className="muted small">{t.admin.openReports(target.openReports)}</span>
          )}
        </Person>
      </div>

      {report.note && (
        <div className="admin-report__note">
          <span className="field__label">{t.admin.note}</span>
          <p>{report.note}</p>
        </div>
      )}

      {report.evidence.length > 0 ? (
        <details className="admin-report__evidence">
          <summary>{t.admin.evidence(report.evidence.length)}</summary>
          <p className="field__hint">{t.admin.evidenceHint}</p>
          <ol>
            {report.evidence.map((item) => (
              <li key={item.messageId}>
                <span className="muted small">{formatDate(item.createdAt)}</span>
                <p className="admin-report__quote">{item.text}</p>
              </li>
            ))}
          </ol>
        </details>
      ) : (
        <p className="muted small">{t.admin.noEvidence}</p>
      )}

      {report.resolvedAt && (
        <p className="muted small">
          {report.resolvedBy
            ? t.admin.resolvedBy(report.resolvedBy, formatDate(report.resolvedAt))
            : t.admin.resolvedAt(formatDate(report.resolvedAt))}
        </p>
      )}
      {toggle.error && (
        <p className="form-error" role="alert">
          {toggle.error.message || t.admin.actionFailed}
        </p>
      )}

      <div className="admin-report__actions">
        <button
          type="button"
          className="btn btn--primary btn--sm"
          disabled={toggle.isPending}
          onClick={() => toggle.mutate()}
        >
          {report.resolvedAt ? t.admin.reopen : t.admin.resolve}
        </button>
        {target && !target.isAdmin && (
          <>
            {target.bannedAt ? (
              <button type="button" className="btn btn--secondary btn--sm" onClick={() => actions.unban(target)}>
                {t.admin.unban}
              </button>
            ) : (
              <button type="button" className="btn btn--secondary btn--sm" onClick={() => actions.ban(target)}>
                {t.admin.ban}
              </button>
            )}
            <button type="button" className="btn btn--danger btn--sm" onClick={() => actions.remove(target)}>
              {t.admin.deleteUser}
            </button>
          </>
        )}
      </div>
    </li>
  );
}

function Person({
  label,
  user,
  children,
}: {
  label: string;
  user: { displayName: string; username: string } | null;
  children?: React.ReactNode;
}) {
  return (
    <div className="admin-report__person">
      <span className="field__label">{label}</span>
      <span className="member-row admin-report__user">
        <Avatar name={user?.displayName ?? t.admin.deletedUser} small />
        <span className="person__text">
          <span className="truncate" style={{ display: "block" }}>
            {user?.displayName ?? t.admin.deletedUser}
          </span>
          {user && <span className="muted small">@{user.username}</span>}
        </span>
      </span>
      {children && <span className="admin-report__badges">{children}</span>}
    </div>
  );
}

/** Deleting an account cannot be undone, so the moderator types the username to confirm. */
function DeleteUserDialog({
  user,
  onClose,
  onDeleted,
}: {
  user: Target | null;
  onClose: () => void;
  onDeleted: () => void;
}) {
  return (
    <ModalDialog open={Boolean(user)} onClose={onClose} labelledBy="admin-delete-title">
      {user && <DeleteUserForm user={user} onClose={onClose} onDeleted={onDeleted} />}
    </ModalDialog>
  );
}

function DeleteUserForm({ user, onClose, onDeleted }: { user: Target; onClose: () => void; onDeleted: () => void }) {
  const [typed, setTyped] = useState("");
  const remove = useMutation({
    mutationFn: () => api.adminDeleteUser(user.id),
    onSuccess: () => {
      onDeleted();
      onClose();
    },
  });
  const ready = typed.trim().toLowerCase() === user.username && !remove.isPending;
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) remove.mutate();
  };

  return (
    <form className="dialog__form" onSubmit={onSubmit}>
      <h2 className="dialog__title" id="admin-delete-title">
        {t.admin.deleteTitle(user.displayName)}
      </h2>
      <p className="muted small">{t.admin.deleteBody}</p>
      <label className="field">
        <span className="field__label">{t.admin.deleteConfirm(user.username)}</span>
        <input
          className="input"
          autoCapitalize="none"
          spellCheck={false}
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          autoFocus
        />
      </label>
      {remove.error && (
        <p className="form-error" role="alert">
          {remove.error.message || t.admin.actionFailed}
        </p>
      )}
      <div className="dialog__stack">
        <button className="btn btn--block btn--danger" disabled={!ready}>
          {t.admin.deleteUser}
        </button>
        <button type="button" className="btn btn--block" disabled={remove.isPending} onClick={onClose}>
          {t.common.cancel}
        </button>
      </div>
    </form>
  );
}
