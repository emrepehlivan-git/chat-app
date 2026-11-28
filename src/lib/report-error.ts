/**
 * Tarayıcıda yakalanan hataları sunucu günlüğüne gönderir. Aynı hata bir kez, sayfa başına en fazla
 * birkaç kez gönderilir. Mesaj içeriği veya kişisel veri eklenmez; yalnızca hata metni ve yığın.
 */
const MAX_REPORTS = 5;
const sent = new Set<string>();

export function reportClientError(error: unknown, digest?: string) {
  if (typeof window === "undefined" || sent.size >= MAX_REPORTS) return;
  const message = error instanceof Error ? error.message : String(error);
  const key = `${digest ?? ""}:${message}`;
  if (sent.has(key)) return;
  sent.add(key);

  const body = JSON.stringify({
    message: message.slice(0, 1000),
    digest,
    stack: error instanceof Error ? error.stack?.slice(0, 4000) : undefined,
    path: window.location.pathname.slice(0, 500),
    userAgent: navigator.userAgent.slice(0, 500),
  });
  // Sayfa kapanırken de gitsin.
  if (navigator.sendBeacon?.("/api/client-errors", new Blob([body], { type: "application/json" }))) return;
  void fetch("/api/client-errors", { method: "POST", body, headers: { "Content-Type": "application/json" }, keepalive: true }).catch(
    () => undefined,
  );
}
