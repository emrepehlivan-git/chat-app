"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Laptop, ShieldCheck, X } from "lucide-react";
import Link from "next/link";
import { type FormEvent, useEffect, useState } from "react";
import { ApiError, api } from "@/lib/api-client";
import { queryKeys } from "@/lib/chat-cache";
import { closeSession } from "@/lib/e2e/session";
import { createRecoveryCode, NoKeyError, WrongPasswordError } from "@/lib/e2e/setup";
import {
  disableNotifications,
  dropPushSubscription,
  enableNotifications,
  hasPushSubscription,
  loadSettings,
  notificationsSupported,
  saveSettings,
} from "@/lib/notifications";
import type { SessionInfo } from "@/lib/types";
import { useChatStore } from "@/stores/chat-store";
import { Avatar } from "./avatar";
import { useIsAdmin, useMe } from "./chat-shell";
import { type ConfirmRequest, ConfirmDialog } from "./confirm-dialog";
import { ModalDialog } from "./modal-dialog";
import { LOCALE, t } from "@/lib/i18n";

export function SettingsDialog() {
  const open = useChatStore((s) => s.settingsOpen);
  const setOpen = useChatStore((s) => s.setSettingsOpen);
  return (
    <ModalDialog open={open} onClose={() => setOpen(false)} labelledBy="settings-title" tall>
      {open && <Settings onClose={() => setOpen(false)} />}
    </ModalDialog>
  );
}

function Settings({ onClose }: { onClose: () => void }) {
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  return (
    <div className="dialog__form">
      <div className="dialog__head">
        <h2 className="dialog__title" id="settings-title">
          {t.settings.title}
        </h2>
        <button type="button" className="icon-btn" aria-label={t.common.close} onClick={onClose}>
          <X size={20} aria-hidden="true" />
        </button>
      </div>
      <div className="settings">
        <NotificationSection />
        <RecoverySection />
        <SessionsSection onConfirm={setConfirm} />
        <BlockedSection onConfirm={setConfirm} />
        <AdminSection />
        <DeleteAccountSection />
      </div>
      <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} />
    </div>
  );
}

function Section({ id, title, hint, children }: { id: string; title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="settings__section" aria-labelledby={id}>
      <h3 className="settings__title" id={id}>
        {title}
      </h3>
      {hint && <p className="field__hint">{hint}</p>}
      {children}
    </section>
  );
}

function NotificationSection() {
  const [settings, setSettings] = useState(loadSettings);
  // Rendered only after the dialog opens on the client, so the browser API can be read directly.
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">(() =>
    notificationsSupported() ? Notification.permission : "unsupported",
  );
  const [push, setPush] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void hasPushSubscription().then(setPush).catch(() => setPush(false));
  }, []);

  const enabled = settings.enabled && permission === "granted";

  const toggle = async () => {
    setBusy(true);
    setMessage(null);
    if (enabled) {
      await disableNotifications();
      setPush(false);
    } else {
      const result = await enableNotifications();
      setPush(result.push);
      if (result.error) setMessage(result.error);
      else if (!result.push) setMessage(t.settings.notifications.tabOnlyNotice);
    }
    setPermission(notificationsSupported() ? Notification.permission : "unsupported");
    setSettings(loadSettings());
    setBusy(false);
  };

  const togglePreview = () => {
    const next = { ...settings, preview: !settings.preview };
    saveSettings(next);
    setSettings(next);
  };

  if (permission === "unsupported") {
    return (
      <Section id="settings-notifications" title={t.settings.notifications.title}>
        <p className="muted small">{t.settings.notifications.unsupported}</p>
      </Section>
    );
  }

  return (
    <Section
      id="settings-notifications"
      title={t.settings.notifications.title}
      hint={t.settings.notifications.hint}
    >
      <label className="choice">
        <input type="checkbox" checked={enabled} disabled={busy || permission === "denied"} onChange={toggle} />
        <span>
          {t.settings.notifications.enable}
          {enabled && <span className="field__hint" style={{ display: "block" }}>{push ? t.settings.notifications.pushOn : t.settings.notifications.pushOff}</span>}
        </span>
      </label>
      <label className="choice">
        <input type="checkbox" checked={settings.preview} disabled={!enabled} onChange={togglePreview} />
        {t.settings.notifications.preview}
      </label>
      {permission === "denied" && (
        <p className="field__hint field__hint--error">{t.settings.notifications.blocked}</p>
      )}
      {message && <p className="field__hint">{message}</p>}
    </Section>
  );
}

const dateTime = new Intl.DateTimeFormat(LOCALE, { dateStyle: "medium", timeStyle: "short" });

function describeAgent(agent: string | null) {
  if (!agent) return t.settings.sessions.unknownDevice;
  const browser = /Edg\//.test(agent)
    ? "Edge"
    : /Firefox\//.test(agent)
      ? "Firefox"
      : /Chrome\//.test(agent)
        ? "Chrome"
        : /Safari\//.test(agent)
          ? "Safari"
          : t.settings.sessions.browserFallback;
  const os = /iPhone|iPad/.test(agent)
    ? "iOS"
    : /Android/.test(agent)
      ? "Android"
      : /Mac OS X/.test(agent)
        ? "macOS"
        : /Windows/.test(agent)
          ? "Windows"
          : /Linux/.test(agent)
            ? "Linux"
            : "";
  return os ? `${browser}, ${os}` : browser;
}

function SessionsSection({ onConfirm }: { onConfirm: (request: ConfirmRequest) => void }) {
  const client = useQueryClient();
  const sessions = useQuery({ queryKey: queryKeys.sessions, queryFn: api.sessions });
  const refresh = () => client.invalidateQueries({ queryKey: queryKeys.sessions });
  const others = sessions.data?.filter((s) => !s.current) ?? [];

  const revoke = (session: SessionInfo) =>
    onConfirm({
      title: t.settings.sessions.revokeTitle,
      body: t.settings.sessions.revokeBody(describeAgent(session.userAgent)),
      action: t.settings.sessions.revoke,
      danger: true,
      onConfirm: () => api.revokeSession(session.id).then(refresh),
    });

  const revokeOthers = () =>
    onConfirm({
      title: t.settings.sessions.revokeOthersTitle,
      body: t.settings.sessions.revokeOthersBody,
      action: t.settings.sessions.revokeOthers,
      danger: true,
      onConfirm: () => api.revokeOtherSessions().then(refresh),
    });

  return (
    <Section id="settings-sessions" title={t.settings.sessions.title} hint={t.settings.sessions.hint}>
      {sessions.isPending && <p className="muted small">{t.settings.sessions.loading}</p>}
      {sessions.isError && <p className="form-error">{t.settings.sessions.loadFailed}</p>}
      <ul className="member-list">
        {sessions.data?.map((session) => (
          <li className="member-row" key={session.id}>
            <Laptop size={20} aria-hidden="true" />
            <span className="person__text">
              <span className="truncate" style={{ display: "block" }}>
                {describeAgent(session.userAgent)}
                {session.current && <span className="role-badge">{t.settings.sessions.thisDevice}</span>}
              </span>
              <span className="muted small">
                {session.ipAddress ? `${session.ipAddress} · ` : ""}{t.settings.sessions.lastActive(dateTime.format(new Date(session.updatedAt)))}
              </span>
            </span>
            {!session.current && (
              <button type="button" className="btn btn--secondary btn--sm" onClick={() => revoke(session)}>
                {t.settings.sessions.close}
              </button>
            )}
          </li>
        ))}
      </ul>
      {others.length > 1 && (
        <button type="button" className="btn btn--secondary btn--sm" onClick={revokeOthers}>
          {t.settings.sessions.revokeAll}
        </button>
      )}
    </Section>
  );
}

function BlockedSection({ onConfirm }: { onConfirm: (request: ConfirmRequest) => void }) {
  const client = useQueryClient();
  const blocks = useQuery({ queryKey: queryKeys.blocks, queryFn: api.blocks });

  return (
    <Section id="settings-blocked" title={t.settings.blocked.title}>
      {blocks.isPending && <p className="muted small">{t.settings.blocked.loading}</p>}
      {blocks.data?.length === 0 && <p className="muted small">{t.settings.blocked.empty}</p>}
      <ul className="member-list">
        {blocks.data?.map((user) => (
          <li className="member-row" key={user.id}>
            <Avatar name={user.displayName} small />
            <span className="person__text">
              <span className="truncate" style={{ display: "block" }}>
                {user.displayName}
              </span>
              <span className="muted small">@{user.username}</span>
            </span>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() =>
                onConfirm({
                  title: t.thread.unblockTitle(user.displayName),
                  body: t.thread.unblockBody,
                  action: t.thread.unblock,
                  onConfirm: () => api.unblock(user.id).then(() => client.invalidateQueries({ queryKey: queryKeys.blocks })),
                })
              }
            >
              {t.thread.unblock}
            </button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function RecoverySection() {
  const client = useQueryClient();
  const status = useQuery({ queryKey: queryKeys.recovery, queryFn: api.recoveryStatus });
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const create = useMutation({
    mutationFn: () => createRecoveryCode(password),
    onSuccess: (next) => {
      setCode(next);
      setPassword("");
      setOpen(false);
      void client.invalidateQueries({ queryKey: queryKeys.recovery });
    },
  });

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (password && !create.isPending) create.mutate();
  };
  const copy = async () => {
    if (!code) return;
    await navigator.clipboard.writeText(code).catch(() => undefined);
    setCopied(true);
  };
  const error =
    create.error instanceof WrongPasswordError
      ? t.errors.wrongPassword
      : create.error instanceof NoKeyError
        ? t.errors.recovery.noKey
        : create.error
          ? t.settings.recovery.failed
          : null;
  const data = status.data;

  return (
    <Section id="settings-recovery" title={t.settings.recovery.title} hint={t.settings.recovery.hint}>
      {code ? (
        <div className="recovery-code" role="status">
          <p className="settings__title">{t.settings.recovery.showTitle}</p>
          <p className="muted small">{t.settings.recovery.showBody}</p>
          <code className="recovery-code__value" data-testid="recovery-code">
            {code}
          </code>
          <div className="group__add-actions">
            <button type="button" className="btn btn--secondary btn--sm" onClick={copy}>
              {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
              {copied ? t.settings.recovery.copied : t.settings.recovery.copy}
            </button>
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => {
                setCode(null);
                setCopied(false);
              }}
            >
              {t.settings.recovery.done}
            </button>
          </div>
        </div>
      ) : (
        <>
          {status.isPending && <p className="muted small">{t.settings.sessions.loading}</p>}
          {data && !data.configured && <p className="muted small">{t.settings.recovery.none}</p>}
          {data?.configured && (
            <p className="muted small">
              {t.settings.recovery.active(dateTime.format(new Date(data.createdAt)))}
            </p>
          )}
          {data?.configured && !data.coversCurrentKey && (
            <p className="field__hint field__hint--error">{t.settings.recovery.stale}</p>
          )}
          {!open ? (
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => setOpen(true)} disabled={!data}>
              {data?.configured ? t.settings.recovery.regenerate : t.settings.recovery.create}
            </button>
          ) : (
            <form className="settings__danger" onSubmit={onSubmit}>
              {data?.configured && <p className="field__hint">{t.settings.recovery.regenerateNotice}</p>}
              <label className="field">
                <span className="field__label">{t.settings.recovery.password}</span>
                <input
                  className="input"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoFocus
                />
              </label>
              {error && (
                <p className="form-error" role="alert">
                  {error}
                </p>
              )}
              <div className="group__add-actions">
                <button type="button" className="btn btn--secondary" onClick={() => setOpen(false)} disabled={create.isPending}>
                  {t.common.cancel}
                </button>
                <button className="btn btn--primary" disabled={!password || create.isPending}>
                  {create.isPending ? t.settings.recovery.working : t.settings.recovery.generate}
                </button>
              </div>
            </form>
          )}
        </>
      )}
    </Section>
  );
}

function AdminSection() {
  if (!useIsAdmin()) return null;
  return (
    <Section id="settings-admin" title={t.settings.admin.title} hint={t.settings.admin.hint}>
      <Link className="btn btn--secondary btn--sm" href="/admin">
        <ShieldCheck size={16} aria-hidden="true" />
        {t.settings.admin.open}
      </Link>
    </Section>
  );
}

function DeleteAccountSection() {
  const me = useMe();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [confirmText, setConfirmText] = useState("");

  const remove = useMutation({
    mutationFn: async () => {
      await dropPushSubscription();
      await api.deleteAccount(password);
      await closeSession(me.id);
    },
    onSuccess: () => window.location.assign("/register"),
  });

  const ready = password !== "" && confirmText.trim().toLowerCase() === me.username && !remove.isPending;
  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) remove.mutate();
  };
  const error = remove.error instanceof ApiError ? remove.error.message : remove.error ? t.settings.account.deleteFailed : null;

  return (
    <Section
      id="settings-delete"
      title={t.settings.account.title}
      hint={t.settings.account.hint}
    >
      {!open ? (
        <button type="button" className="btn btn--danger btn--sm" onClick={() => setOpen(true)}>
          {t.settings.account.deleteMine}
        </button>
      ) : (
        <form className="settings__danger" onSubmit={onSubmit}>
          <label className="field">
            <span className="field__label">{t.settings.account.password}</span>
            <input
              className="input"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoFocus
            />
          </label>
          <label className="field">
            <span className="field__label">
              {t.settings.account.confirmUsername}<strong>{me.username}</strong>
            </span>
            <input
              className="input"
              autoCapitalize="none"
              spellCheck={false}
              value={confirmText}
              onChange={(e) => setConfirmText(e.target.value)}
            />
          </label>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div className="group__add-actions">
            <button type="button" className="btn btn--secondary" onClick={() => setOpen(false)} disabled={remove.isPending}>
              {t.common.cancel}
            </button>
            <button className="btn btn--danger" disabled={!ready}>
              {t.settings.account.deleteForever}
            </button>
          </div>
        </form>
      )}
    </Section>
  );
}
