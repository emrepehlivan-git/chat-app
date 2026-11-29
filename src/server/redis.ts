import { Redis } from "ioredis";
import { logger } from "@/lib/logger";

/**
 * Optional Redis connection. With REDIS_URL set, several app instances share Socket.IO rooms, rate limits
 * and presence through it; without it everything stays in process memory (a single instance).
 */

const log = logger.child("redis");

// server.ts and the Next routes are bundled separately but run in one process; share one connection.
const store = globalThis as unknown as { __chatRedis?: Redis; __chatRedisCopies?: Redis[] };
const copies = (store.__chatRedisCopies ??= []);

export const redisUrl = () => process.env.REDIS_URL || null;

export function getRedis(): Redis | null {
  const url = redisUrl();
  if (!url) return null;
  if (!store.__chatRedis) {
    const client = new Redis(url, {
      // Fail a command quickly instead of queueing it forever; callers fall back to local state.
      maxRetriesPerRequest: 2,
      enableOfflineQueue: true,
    });
    client.on("error", (error) => log.error("Redis connection error", { err: error }));
    store.__chatRedis = client;
  }
  return store.__chatRedis;
}

/** A separate connection for a subscriber (a subscribed connection cannot run other commands). */
export function duplicateRedis(): Redis | null {
  const client = getRedis();
  if (!client) return null;
  const copy = client.duplicate();
  copy.on("error", (error) => log.error("Redis connection error", { err: error, role: "subscriber" }));
  copies.push(copy);
  return copy;
}

/** Closes the shared connection and every subscriber copy; open connections would keep the process alive. */
export async function closeRedis() {
  const all = [...copies.splice(0), ...(store.__chatRedis ? [store.__chatRedis] : [])];
  store.__chatRedis = undefined;
  await Promise.allSettled(all.map((client) => client.quit()));
}

/** Namespaces every key, so the app can share a Redis database with other software. */
export const redisKey = (...parts: string[]) => ["chat", ...parts].join(":");
