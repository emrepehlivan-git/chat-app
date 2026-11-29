"use client";

import { useEffect } from "react";
import { reportClientError } from "@/lib/report-error";
import { t } from "@/lib/i18n";

/**
 * Shown when the root layout itself crashes. globals.css and fonts may not have loaded in that case,
 * so styles are inline.
 */
export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    reportClientError(error, error.digest);
  }, [error]);

  return (
    <html lang={t.htmlLang}>
      <body
        style={{
          margin: 0,
          minHeight: "100dvh",
          display: "grid",
          placeItems: "center",
          padding: 16,
          background: "#2f5d52",
          color: "#1d2b27",
          fontFamily: "system-ui, sans-serif",
        }}
      >
        <main style={{ width: "min(480px, 100%)", padding: 32, borderRadius: 24, background: "#ebe6d9" }}>
          <h1 style={{ margin: "0 0 12px", fontFamily: "Georgia, serif", fontWeight: 400, fontSize: 32 }}>
            {t.errorPage.globalTitle}
          </h1>
          <p style={{ margin: "0 0 16px", color: "#535f59" }}>
            {t.errorPage.globalBody}
          </p>
          {error.digest && <p style={{ margin: "0 0 16px", color: "#535f59", fontSize: 14 }}>{t.common.errorCode(error.digest)}</p>}
          <button
            onClick={reset}
            style={{
              width: "100%",
              minHeight: 48,
              border: 0,
              borderRadius: 14,
              background: "#2f5d52",
              color: "#f8f5ec",
              font: "inherit",
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            {t.common.retry}
          </button>
        </main>
      </body>
    </html>
  );
}
