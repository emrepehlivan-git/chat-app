"use client";

import { type FormEvent, useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api-client";
import { type Identity, isE2ESupported } from "@/lib/e2e/crypto";
import { setActiveIdentity } from "@/lib/e2e/session";
import { ensureIdentity, WrongPasswordError } from "@/lib/e2e/setup";
import { loadIdentity } from "@/lib/e2e/store";
import type { PublicUser } from "@/lib/types";
import { t } from "@/lib/i18n";

type Phase = "loading" | "unsupported" | "error" | "password" | "ready";
type GateResult = { phase: "ready"; identity: Identity } | { phase: Exclude<Phase, "ready" | "loading"> };

/** Decides which gate screen applies. State is only touched once these async checks have finished. */
async function resolveGate(userId: string): Promise<GateResult> {
  if (!isE2ESupported()) return { phase: "unsupported" };
  try {
    const [{ key }, local] = await Promise.all([api.myKey(), loadIdentity(userId)]);
    if (local && local.keyId === key?.keyId && key.backup?.v === 2) return { phase: "ready", identity: local };
    return { phase: "password" };
  } catch {
    return { phase: "error" };
  }
}

/**
 * The chat UI only loads while an encryption key is unlocked on this device. The key is normally prepared
 * at sign-in; the password is asked once only when a session stayed open but the key is not on the device.
 */
export function E2EGate({ user, children }: { user: PublicUser; children: React.ReactNode }) {
  const [phase, setPhase] = useState<Phase>("loading");

  const activate = useCallback((identity: Identity) => {
    setActiveIdentity(identity);
    setPhase("ready");
  }, []);

  const apply = useCallback(
    (result: GateResult) => (result.phase === "ready" ? activate(result.identity) : setPhase(result.phase)),
    [activate],
  );

  useEffect(() => {
    let cancelled = false;
    void resolveGate(user.id).then((result) => {
      if (!cancelled) apply(result);
    });
    return () => {
      cancelled = true;
    };
  }, [apply, user.id]);

  const retry = () => {
    setPhase("loading");
    void resolveGate(user.id).then(apply);
  };

  if (phase === "ready") return children;

  return (
    <div className="gate">
      <main className="gate__panel">
        <span className="brand">{t.app.name}</span>
        {phase === "loading" && <p className="muted">{t.gate.preparing}</p>}
        {phase === "unsupported" && (
          <>
            <h1 className="gate__title">{t.gate.insecureTitle}</h1>
            <p className="muted">{t.gate.insecureBody}</p>
          </>
        )}
        {phase === "error" && (
          <>
            <p className="form-error" role="alert">
              {t.gate.connectFailed}
            </p>
            <button className="btn btn--secondary btn--block" onClick={retry}>
              {t.common.retryPlease}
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
      setError(cause instanceof WrongPasswordError ? t.errors.wrongPassword : t.errors.generic);
      setBusy(false);
    }
  };

  return (
    <form className="gate__form" onSubmit={onSubmit}>
      <h1 className="gate__title">{t.gate.passwordTitle}</h1>
      <p className="muted">{t.gate.passwordBody}</p>
      <label className="field">
        <span className="field__label">{t.gate.password}</span>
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
        {t.gate.continue}
      </button>
    </form>
  );
}
