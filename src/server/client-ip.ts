import type { IncomingMessage } from "node:http";

/** server.ts her isteğe bu başlığı kendisi yazar; istemcinin gönderdiği değer silinir. */
export const CLIENT_IP_HEADER = "x-client-ip";

const trustProxy = () => process.env.TRUST_PROXY === "true";

/**
 * İsteğin gerçek kaynağı. X-Forwarded-For'un en solundaki değeri istemci kendisi yazabilir; güvenilir
 * tek değer bizim vekil sunucumuzun eklediği en sağdakidir. Vekil yoksa (TRUST_PROXY kapalı) başlık
 * tamamen yok sayılır, yoksa herkes hız sınırını sahte IP ile atlatırdı.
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

/** İstek başlığını güvenilir değerle değiştirir; Next rotaları ve Better Auth bunu okur. */
export function stampClientIp(req: IncomingMessage) {
  const ip = resolveClientIp(req);
  req.headers[CLIENT_IP_HEADER] = ip;
  return ip;
}
