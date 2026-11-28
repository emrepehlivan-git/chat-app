"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Laptop, X } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { ApiError, api } from "@/lib/api-client";
import { queryKeys } from "@/lib/chat-cache";
import { closeSession } from "@/lib/e2e/session";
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
import { useMe } from "./chat-shell";
import { type ConfirmRequest, ConfirmDialog } from "./confirm-dialog";
import { ModalDialog } from "./modal-dialog";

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
          Ayarlar
        </h2>
        <button type="button" className="icon-btn" aria-label="Pencereyi kapat" onClick={onClose}>
          <X size={20} aria-hidden="true" />
        </button>
      </div>
      <div className="settings">
        <NotificationSection />
        <SessionsSection onConfirm={setConfirm} />
        <BlockedSection onConfirm={setConfirm} />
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
  const [permission, setPermission] = useState<NotificationPermission | "unsupported">("default");
  const [push, setPush] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setPermission(notificationsSupported() ? Notification.permission : "unsupported");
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
      else if (!result.push) setMessage("Bildirimler bu sekme açıkken gelir. Kapalıyken bildirim için sunucuda push açık olmalı.");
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
      <Section id="settings-notifications" title="Bildirimler">
        <p className="muted small">Bu tarayıcı bildirimleri desteklemiyor.</p>
      </Section>
    );
  }

  return (
    <Section
      id="settings-notifications"
      title="Bildirimler"
      hint="Mesaj önizlemesi bu cihazda çözülür. Uygulama kapalıyken gelen bildirimde içerik görünmez, çünkü sunucu içeriği bilmez."
    >
      <label className="choice">
        <input type="checkbox" checked={enabled} disabled={busy || permission === "denied"} onChange={toggle} />
        <span>
          Yeni mesajlarda bildir
          {enabled && <span className="field__hint" style={{ display: "block" }}>{push ? "Uygulama kapalıyken de bildirim gelir." : "Yalnızca sekme açıkken."}</span>}
        </span>
      </label>
      <label className="choice">
        <input type="checkbox" checked={settings.preview} disabled={!enabled} onChange={togglePreview} />
        Bildirimde mesaj önizlemesini göster
      </label>
      {permission === "denied" && (
        <p className="field__hint field__hint--error">Bildirim izni tarayıcıda engellenmiş. Site ayarlarından açabilirsiniz.</p>
      )}
      {message && <p className="field__hint">{message}</p>}
    </Section>
  );
}

const dateTime = new Intl.DateTimeFormat("tr-TR", { dateStyle: "medium", timeStyle: "short" });

function describeAgent(agent: string | null) {
  if (!agent) return "Bilinmeyen cihaz";
  const browser = /Edg\//.test(agent)
    ? "Edge"
    : /Firefox\//.test(agent)
      ? "Firefox"
      : /Chrome\//.test(agent)
        ? "Chrome"
        : /Safari\//.test(agent)
          ? "Safari"
          : "Tarayıcı";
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
      title: "Bu oturum kapatılsın mı?",
      body: `${describeAgent(session.userAgent)} cihazındaki oturum hemen kapanır ve şifreleme anahtarı o cihazdan silinir.`,
      action: "Oturumu kapat",
      danger: true,
      onConfirm: () => api.revokeSession(session.id).then(refresh),
    });

  const revokeOthers = () =>
    onConfirm({
      title: "Diğer tüm oturumlar kapatılsın mı?",
      body: "Bu cihaz dışındaki tüm cihazlarda oturumunuz kapanır.",
      action: "Diğer oturumları kapat",
      danger: true,
      onConfirm: () => api.revokeOtherSessions().then(refresh),
    });

  return (
    <Section id="settings-sessions" title="Açık oturumlar" hint="Tanımadığınız bir cihaz görürseniz oturumu kapatıp şifrenizi değiştirin.">
      {sessions.isPending && <p className="muted small">Yükleniyor…</p>}
      {sessions.isError && <p className="form-error">Oturumlar yüklenemedi.</p>}
      <ul className="member-list">
        {sessions.data?.map((session) => (
          <li className="member-row" key={session.id}>
            <Laptop size={20} aria-hidden="true" />
            <span className="person__text">
              <span className="truncate" style={{ display: "block" }}>
                {describeAgent(session.userAgent)}
                {session.current && <span className="role-badge">Bu cihaz</span>}
              </span>
              <span className="muted small">
                {session.ipAddress ? `${session.ipAddress} · ` : ""}Son etkinlik {dateTime.format(new Date(session.updatedAt))}
              </span>
            </span>
            {!session.current && (
              <button type="button" className="btn btn--secondary btn--sm" onClick={() => revoke(session)}>
                Kapat
              </button>
            )}
          </li>
        ))}
      </ul>
      {others.length > 1 && (
        <button type="button" className="btn btn--secondary btn--sm" onClick={revokeOthers}>
          Diğer tüm oturumları kapat
        </button>
      )}
    </Section>
  );
}

function BlockedSection({ onConfirm }: { onConfirm: (request: ConfirmRequest) => void }) {
  const client = useQueryClient();
  const blocks = useQuery({ queryKey: queryKeys.blocks, queryFn: api.blocks });

  return (
    <Section id="settings-blocked" title="Engellenen kişiler">
      {blocks.isPending && <p className="muted small">Yükleniyor…</p>}
      {blocks.data?.length === 0 && <p className="muted small">Kimseyi engellemediniz.</p>}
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
                  title: `${user.displayName} kişisinin engeli kaldırılsın mı?`,
                  body: "Birbirinize yeniden mesaj gönderebilir ve çevrimiçi durumunuzu görebilirsiniz.",
                  action: "Engeli kaldır",
                  onConfirm: () => api.unblock(user.id).then(() => client.invalidateQueries({ queryKey: queryKeys.blocks })),
                })
              }
            >
              Engeli kaldır
            </button>
          </li>
        ))}
      </ul>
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
  const error = remove.error instanceof ApiError ? remove.error.message : remove.error ? "Hesap silinemedi." : null;

  return (
    <Section
      id="settings-delete"
      title="Hesabı sil"
      hint="Hesabınız, gönderdiğiniz tüm mesajlar ve dosyalar kalıcı olarak silinir. Bu işlem geri alınamaz."
    >
      {!open ? (
        <button type="button" className="btn btn--danger btn--sm" onClick={() => setOpen(true)}>
          Hesabımı sil
        </button>
      ) : (
        <form className="settings__danger" onSubmit={onSubmit}>
          <label className="field">
            <span className="field__label">Şifreniz</span>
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
              Onaylamak için kullanıcı adınızı yazın: <strong>{me.username}</strong>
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
              Vazgeç
            </button>
            <button className="btn btn--danger" disabled={!ready}>
              Hesabı kalıcı olarak sil
            </button>
          </div>
        </form>
      )}
    </Section>
  );
}
