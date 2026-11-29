"use client";

import { useMutation } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import type { FormEvent } from "react";
import { signIn, signUp } from "@/lib/auth-client";
import { isE2ESupported } from "@/lib/e2e/crypto";
import { ensureIdentity } from "@/lib/e2e/setup";
import { Avatar } from "./avatar";
import { t } from "@/lib/i18n";

const COPY = {
  login: { ...t.auth.login, switchHref: "/register" },
  register: { ...t.auth.register, switchHref: "/login" },
};

export function AuthForm({ mode }: { mode: "login" | "register" }) {
  const router = useRouter();
  const copy = COPY[mode];

  const mutation = useMutation({
    mutationFn: async (form: FormData) => {
      const username = String(form.get("username") ?? "");
      const password = String(form.get("password") ?? "");
      await (mode === "login"
        ? signIn({ username, password })
        : signUp({ username, password, displayName: String(form.get("displayName") ?? "") }));
      // Encryption works invisibly. If it fails here (e.g. network error), the chat screen asks for the password once more.
      if (isE2ESupported()) await ensureIdentity(password).catch(() => undefined);
    },
    onSuccess: () => {
      router.replace("/chat");
      router.refresh();
    },
  });

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    mutation.mutate(new FormData(event.currentTarget));
  };

  return (
    <div className="auth">
      <main className="auth__main">
        <div className="auth__head">
          <span className="brand">{t.app.name}</span>
        </div>
        <form className="auth__form" onSubmit={onSubmit}>
          <h1 className="auth__title">{copy.title}</h1>

          {mode === "register" && (
            <label className="field">
              <span className="field__label">{t.auth.displayName}</span>
              <input className="input" name="displayName" autoComplete="name" maxLength={48} required />
            </label>
          )}
          <label className="field">
            <span className="field__label">{t.auth.username}</span>
            <input
              className="input"
              name="username"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              aria-describedby={mode === "register" ? "username-hint" : undefined}
              required
            />
            {mode === "register" && (
              <span className="field__hint" id="username-hint">
                {t.auth.usernameHint}
              </span>
            )}
          </label>
          <label className="field">
            <span className="field__label">{t.auth.password}</span>
            <input
              className="input"
              name="password"
              type="password"
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              minLength={mode === "register" ? 8 : undefined}
              required
            />
          </label>

          {mutation.error && (
            <p className="form-error" role="alert">
              {mutation.error.message}
            </p>
          )}

          <button className="btn btn--primary btn--block" disabled={mutation.isPending}>
            {copy.submit}
          </button>
          {mode === "login" && (
            <p className="auth__switch">
              <Link className="link" href="/recover">
                {t.auth.forgot}
              </Link>
            </p>
          )}
          <p className="auth__switch">
            {copy.switchText}{" "}
            <Link className="link" href={copy.switchHref}>
              {copy.switchLink}
            </Link>
          </p>
        </form>
      </main>
      <AuthAside />
    </div>
  );
}

/** Left side of the sign-in screen: a short conversation using the app's own bubbles. */
function AuthAside() {
  return (
    <div className="auth__aside">
      <p className="auth__statement">
        {t.auth.statementBefore}<em>{t.auth.statementEmphasis}</em>{t.auth.statementAfter}
      </p>
      <div className="showcase" aria-hidden="true">
        <div className="showcase__row">
          <Avatar name={t.auth.showcaseName} small />
          <div className="bubble">{t.auth.showcase[0]}</div>
        </div>
        <div className="showcase__row showcase__row--own">
          <div className="bubble">{t.auth.showcase[1]}</div>
        </div>
        <div className="showcase__row">
          <Avatar name={t.auth.showcaseName} small />
          <div className="bubble">{t.auth.showcase[2]}</div>
        </div>
      </div>
      <p className="auth__seal">
        <Lock size={16} aria-hidden="true" />
        {t.auth.seal}
      </p>
    </div>
  );
}
