"use client";

import { type FormEvent, useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api-client";
import { type Identity, isE2ESupported } from "@/lib/e2e/crypto";
import { setActiveIdentity } from "@/lib/e2e/session";
import { ensureIdentity, WrongPasswordError } from "@/lib/e2e/setup";
import { loadIdentity } from "@/lib/e2e/store";
import type { PublicUser } from "@/lib/types";

type Phase = "loading" | "unsupported" | "error" | "password" | "ready";

/**
 * Sohbet arayüzü yalnızca bu cihazda açık bir şifreleme anahtarı varken yüklenir. Anahtar normalde girişte
 * hazırlanır; şifre yalnızca açık kalmış bir oturumda anahtar cihazda yoksa bir kez istenir.
 */
export function E2EGate({ user, children }: { user: PublicUser; children: React.ReactNode }) {
  const [phase, setPhase] = useState<Phase>("loading");

  const activate = useCallback((identity: Identity) => {
    setActiveIdentity(identity);
    setPhase("ready");
  }, []);

  const init = useCallback(async () => {
    if (!isE2ESupported()) return setPhase("unsupported");
    setPhase("loading");
    try {
      const [{ key }, local] = await Promise.all([api.myKey(), loadIdentity(user.id)]);
      if (local && local.keyId === key?.keyId && key.backup?.v === 2) return activate(local);
      setPhase("password");
    } catch {
      setPhase("error");
    }
  }, [activate, user.id]);

  useEffect(() => {
    void init();
  }, [init]);

  if (phase === "ready") return children;

  return (
    <div className="gate">
      <main className="gate__panel">
        <span className="brand">Sohbet</span>
        {phase === "loading" && <p className="muted">Mesajlarınız hazırlanıyor…</p>}
        {phase === "unsupported" && (
          <>
            <h1 className="gate__title">Bu bağlantı güvenli değil</h1>
            <p className="muted">
              Uçtan uca şifreleme yalnızca HTTPS veya localhost üzerinde çalışır. Uygulamayı güvenli bir adresten açın.
            </p>
          </>
        )}
        {phase === "error" && (
          <>
            <p className="form-error" role="alert">
              Bağlanılamadı.
            </p>
            <button className="btn btn--secondary btn--block" onClick={init}>
              Tekrar deneyin
            </button>
          </>
        )}
        {phase === "password" && <PasswordPrompt onUnlock={activate} />}
      </main>
    </div>
  );
}

function PasswordPrompt({ onUnlock }: { onUnlock: (identity: Identity) => void }) {
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      onUnlock(await ensureIdentity(password));
    } catch (cause) {
      setError(cause instanceof WrongPasswordError ? "Şifre hatalı." : "Bir sorun oluştu. Tekrar deneyin.");
      setBusy(false);
    }
  };

  return (
    <form className="gate__form" onSubmit={onSubmit}>
      <h1 className="gate__title">Şifrenizi girin</h1>
      <p className="muted">Mesajlarınızı bu cihazda açmak için hesap şifreniz gerekiyor.</p>
      <label className="field">
        <span className="field__label">Şifre</span>
        <input
          className="input"
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoFocus
          required
        />
      </label>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <button className="btn btn--primary btn--block" disabled={busy}>
        Devam et
      </button>
    </form>
  );
}
