"use client";

import { useEffect } from "react";
import { reportClientError } from "@/lib/report-error";

/** Sayfa çökünce gösterilir. Hata sunucu günlüğüne gider; kullanıcı tekrar deneyebilir. */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    reportClientError(error, error.digest);
  }, [error]);

  return (
    <div className="gate">
      <main className="gate__panel">
        <span className="brand">Sohbet</span>
        <h1 className="gate__title">Bir şeyler ters gitti</h1>
        <p className="muted">
          Beklenmeyen bir hata oluştu ve kaydedildi. Mesajlarınız güvende; sayfayı yeniden deneyebilirsiniz.
        </p>
        {error.digest && <p className="muted small">Hata kodu: {error.digest}</p>}
        <button className="btn btn--primary btn--block" onClick={reset}>
          Tekrar dene
        </button>
        <a className="btn btn--secondary btn--block" href="/chat">
          Sohbetlere dön
        </a>
      </main>
    </div>
  );
}
