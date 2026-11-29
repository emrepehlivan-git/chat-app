"use client";

import { useMutation } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { ApiError } from "@/lib/api-client";
import { signIn } from "@/lib/auth-client";
import { isE2ESupported } from "@/lib/e2e/crypto";
import { ensureIdentity, InvalidRecoveryCodeError, resetWithRecoveryCode } from "@/lib/e2e/setup";
import { t } from "@/lib/i18n";

/** Forgotten password: a recovery code sets a new password, then the user is signed in as usual. */
export function RecoverForm() {
  const router = useRouter();
  const [mismatch, setMismatch] = useState(false);
  const [keyLost, setKeyLost] = useState(false);

  const reset = useMutation({
    mutationFn: async (form: { username: string; code: string; newPassword: string }) => {
      const { keyKept } = await resetWithRecoveryCode(form);
      await signIn({ username: form.username, password: form.newPassword });
      // As at sign-in: if this fails the chat screen asks for the password once more.
      if (isE2ESupported()) await ensureIdentity(form.newPassword).catch(() => undefined);
      return keyKept;
    },
    onSuccess: (keyKept) => {
      if (keyKept) {
        router.replace("/chat");
        router.refresh();
      } else {
        setKeyLost(true);
      }
    },
  });

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const newPassword = String(data.get("newPassword") ?? "");
    if (newPassword !== String(data.get("confirmPassword") ?? "")) {
      setMismatch(true);
      return;
    }
    setMismatch(false);
    reset.mutate({
      username: String(data.get("username") ?? ""),
      code: String(data.get("code") ?? ""),
      newPassword,
    });
  };

  const error = mismatch
    ? t.recover.mismatch
    : reset.error instanceof InvalidRecoveryCodeError
      ? t.errors.recovery.invalidCode
      : reset.error instanceof ApiError
        ? reset.error.message
        : reset.error
          ? t.errors.generic
          : null;

  return (
    <div className="gate">
      <main className="gate__panel">
        <span className="brand">{t.app.name}</span>
        {keyLost ? (
          <>
            <h1 className="gate__title">{t.recover.title}</h1>
            <p className="muted" role="status">
              {t.recover.keysLost}
            </p>
            <button
              type="button"
              className="btn btn--primary btn--block"
              onClick={() => {
                router.replace("/chat");
                router.refresh();
              }}
            >
              {t.recover.continue}
            </button>
          </>
        ) : (
          <form className="gate__form" onSubmit={onSubmit}>
            <h1 className="gate__title">{t.recover.title}</h1>
            <p className="muted">{t.recover.intro}</p>
            <label className="field">
              <span className="field__label">{t.recover.username}</span>
              <input className="input" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false} required />
            </label>
            <label className="field">
              <span className="field__label">{t.recover.code}</span>
              <input
                className="input input--code"
                name="code"
                autoComplete="one-time-code"
                autoCapitalize="characters"
                spellCheck={false}
                aria-describedby="recover-code-hint"
                required
              />
              <span className="field__hint" id="recover-code-hint">
                {t.recover.codeHint}
              </span>
            </label>
            <label className="field">
              <span className="field__label">{t.recover.newPassword}</span>
              <input className="input" name="newPassword" type="password" autoComplete="new-password" minLength={8} required />
            </label>
            <label className="field">
              <span className="field__label">{t.recover.confirmPassword}</span>
              <input className="input" name="confirmPassword" type="password" autoComplete="new-password" minLength={8} required />
            </label>
            {error && (
              <p className="form-error" role="alert">
                {error}
              </p>
            )}
            <button className="btn btn--primary btn--block" disabled={reset.isPending}>
              {reset.isPending ? t.recover.working : t.recover.submit}
            </button>
            <p className="auth__switch">
              <Link className="link" href="/login">
                {t.recover.back}
              </Link>
            </p>
          </form>
        )}
      </main>
    </div>
  );
}
