"use client";

import { useEffect } from "react";
import { reportClientError } from "@/lib/report-error";
import { t } from "@/lib/i18n";

/** Shown when a page crashes. The error goes to the server log; the user can retry. */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    reportClientError(error, error.digest);
  }, [error]);

  return (
    <div className="gate">
      <main className="gate__panel">
        <span className="brand">{t.app.name}</span>
        <h1 className="gate__title">{t.errorPage.title}</h1>
        <p className="muted">{t.errorPage.body}</p>
        {error.digest && <p className="muted small">{t.common.errorCode(error.digest)}</p>}
        <button className="btn btn--primary btn--block" onClick={reset}>
          {t.common.retry}
        </button>
        {/* A full page load after a crash resets all client state; a client-side Link would keep it. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a className="btn btn--secondary btn--block" href="/chat">
          {t.common.back}
        </a>
      </main>
    </div>
  );
}
