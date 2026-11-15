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

const COPY = {
  login: {
    title: "Hesabınıza giriş yapın",
    submit: "Giriş yap",
    switchText: "Hesabınız yok mu?",
    switchLink: "Hesap oluşturun",
    switchHref: "/register",
  },
  register: {
    title: "Sohbet hesabı oluşturun",
    submit: "Hesap oluştur",
    switchText: "Hesabınız var mı?",
    switchLink: "Giriş yapın",
    switchHref: "/login",
  },
} as const;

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
      // Şifreleme görünmez çalışır. Burada olmazsa (ör. ağ hatası) sohbet ekranı şifreyi bir kez daha ister.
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
          <span className="brand">Sohbet</span>
        </div>
        <form className="auth__form" onSubmit={onSubmit}>
          <h1 className="auth__title">{copy.title}</h1>

          {mode === "register" && (
            <label className="field">
              <span className="field__label">Adınız</span>
              <input className="input" name="displayName" autoComplete="name" maxLength={48} required />
            </label>
          )}
          <label className="field">
            <span className="field__label">Kullanıcı adı</span>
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
                Örnek: emre_42. E-posta adresi değil; yalnızca İngilizce harf, rakam ve _.
              </span>
            )}
          </label>
          <label className="field">
            <span className="field__label">Şifre</span>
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

/** Giriş ekranının sol yüzü: uygulamadaki balonların aynısıyla kısa bir konuşma. */
function AuthAside() {
  return (
    <div className="auth__aside">
      <p className="auth__statement">
        Konuşmalarınız <em>yalnızca</em> size ait.
      </p>
      <div className="showcase" aria-hidden="true">
        <div className="showcase__row">
          <Avatar name="Deniz Arslan" small />
          <div className="bubble">Sunum dosyasını gönderdin mi?</div>
        </div>
        <div className="showcase__row showcase__row--own">
          <div className="bubble">Az önce paylaştım, son sayfaya bakman yeterli.</div>
        </div>
        <div className="showcase__row">
          <Avatar name="Deniz Arslan" small />
          <div className="bubble">Süper. Yarın 10:00 uygun mu?</div>
        </div>
      </div>
      <p className="auth__seal">
        <Lock size={16} aria-hidden="true" />
        Mesajlar uçtan uca şifrelidir.
      </p>
    </div>
  );
}
