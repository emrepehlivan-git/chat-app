import { type NextRequest, NextResponse } from "next/server";

/**
 * Adds a per-request, nonce-based Content-Security-Policy to pages. With end-to-end encryption a single
 * XSS is enough to read every message with the unlocked key, so only scripts Next has nonced may run.
 * Next reads the nonce from the request's CSP header and applies it to its own scripts, which is why
 * pages are rendered dynamically (src/app/layout.tsx).
 */
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString("base64");
  const dev = process.env.NODE_ENV !== "production";
  const secure = process.env.COOKIE_SECURE === "true";

  const csp = [
    "default-src 'self'",
    // In development React rebuilds error stacks with eval.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    // React style={{...}} attributes cannot carry a nonce; inline styles cannot run scripts.
    "style-src 'self' 'unsafe-inline'",
    // Decrypted attachments are shown via blob: URLs.
    "img-src 'self' blob: data:",
    "media-src 'self' blob:",
    "font-src 'self'",
    // Socket.IO and the dev HMR socket are same-origin.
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
  // HTTPS only, so a plain-HTTP deployment (e.g. on a LAN) is not locked out.
  if (secure) response.headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  return response;
}

export const config = {
  matcher: [
    {
      // API responses are not HTML; static files and the service worker need no nonce.
      source: "/((?!api/|_next/static|_next/image|favicon.ico|icon.svg|sw.js).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
