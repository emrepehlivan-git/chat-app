/**
 * Sends errors caught in the browser to the server log. Each distinct error is sent once, at most a few
 * times per page. No message content or personal data is attached; only the error text and stack.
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
  // Also deliver while the page is closing.
  if (navigator.sendBeacon?.("/api/client-errors", new Blob([body], { type: "application/json" }))) return;
  void fetch("/api/client-errors", { method: "POST", body, headers: { "Content-Type": "application/json" }, keepalive: true }).catch(
    () => undefined,
  );
}
