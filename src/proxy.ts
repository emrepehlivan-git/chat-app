import { type NextRequest, NextResponse } from "next/server";

/**
 * Sayfalara istek başına nonce'lu Content-Security-Policy ekler. Uçtan uca şifrelemede tek bir XSS,
 * açık anahtarla bütün mesajları okumaya yeter; yalnızca Next'in nonce verdiği betikler çalışabilsin.
 * Next nonce'u istek başlığındaki CSP'den okuyup kendi betiklerine ekler; bu yüzden sayfalar dinamik
 * render edilir (src/app/layout.tsx).
 */
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const dev = process.env.NODE_ENV !== "production";
  const secure = process.env.COOKIE_SECURE === "true";

  const csp = [
    "default-src 'self'",
    // Geliştirmede React hata yığınlarını eval ile kurar.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    // React style={{...}} özniteliklerine nonce verilemez; satır içi stil betik çalıştıramaz.
    "style-src 'self' 'unsafe-inline'",
    // Çözülen ekler blob: adresiyle gösterilir.
    "img-src 'self' blob: data:",
    "media-src 'self' blob:",
    "font-src 'self'",
    // Socket.IO ve geliştirme HMR bağlantısı aynı kökendendir.
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(secure ? ["upgrade-insecure-requests"] : []),
  ].join("; ");

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-nonce", nonce);
  requestHeaders.set("Content-Security-Policy", csp);

  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set("Content-Security-Policy", csp);
  // HTTP üzerinde çalışan bir kurulumu (ör. yerel ağ) kilitlememek için yalnızca HTTPS'te.
  if (secure) response.headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  return response;
}

export const config = {
  matcher: [
    {
      // API yanıtları HTML değildir; statik dosyalar ve service worker nonce gerektirmez.
      source: "/((?!api/|_next/static|_next/image|favicon.ico|icon.svg|sw.js).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
