import type { IncomingMessage } from "node:http";

/** server.ts writes this header on every request; any value sent by the client is overwritten. */
export const CLIENT_IP_HEADER = "x-client-ip";

const trustProxy = () => process.env.TRUST_PROXY === "true";

/**
 * The real origin of the request. The leftmost X-Forwarded-For value is client-controlled; the only
 * trustworthy value is the rightmost one, appended by our own proxy. Without a proxy (TRUST_PROXY off)
 * the header is ignored entirely, otherwise anyone could dodge rate limits with a spoofed IP.
 */
export function resolveClientIp(req: IncomingMessage) {
  if (trustProxy()) {
    const header = req.headers["x-forwarded-for"];
    const value = Array.isArray(header) ? header.join(",") : header;
    const last = value?.split(",").map((part) => part.trim()).filter(Boolean).at(-1);
    if (last) return last;
  }
  return req.socket.remoteAddress ?? "unknown";
}

/** Replaces the request header with the trusted value; Next routes and Better Auth read it. */
export function stampClientIp(req: IncomingMessage) {
  const ip = resolveClientIp(req);
  req.headers[CLIENT_IP_HEADER] = ip;
  return ip;
}
