import { randomUUID } from "node:crypto";
import { logger } from "@/lib/logger";
import { blockedAmong, getContactIds } from "./chat-service";
import { getRedis, redisKey } from "./redis";

/**
 * Who is online. Every instance counts its own connections per user. With REDIS_URL each instance also
 * keeps, per online user, an entry in a sorted set scored by an expiry time and refreshed by a heartbeat;
 * a user is online while any instance's entry is unexpired. An instance that dies without cleaning up
 * stops counting after ENTRY_TTL_MS.
 */

const log = logger.child("presence");
const HEARTBEAT_MS = 20_000;
const ENTRY_TTL_MS = 60_000;

const store = globalThis as unknown as { __chatPresence?: Map<string, number>; __chatInstanceId?: string };
const connectionCounts = (store.__chatPresence ??= new Map<string, number>());
export const instanceId = (store.__chatInstanceId ??= randomUUID());

const presenceKey = (userId: string) => redisKey("presence", userId);
const isLocallyOnline = (userId: string) => (connectionCounts.get(userId) ?? 0) > 0;

/** Increments the connection count; returns true if the user just came online (on any instance). */
export async function connect(userId: string) {
  const count = (connectionCounts.get(userId) ?? 0) + 1;
  connectionCounts.set(userId, count);
  if (count > 1) return false;
  const redis = getRedis();
  if (!redis) return true;
  try {
    const now = Date.now();
    const key = presenceKey(userId);
    const results = await redis
      .multi()
      .zcount(key, now, "+inf")
      .zadd(key, now + ENTRY_TTL_MS, instanceId)
      .pexpire(key, ENTRY_TTL_MS * 2)
      .exec();
    return Number(results?.[0]?.[1] ?? 0) === 0;
  } catch (error) {
    log.warn("Failed to record presence in Redis", { err: error });
    return true;
  }
}

/** Decrements the connection count; returns true if the user just went offline everywhere. */
export async function disconnect(userId: string) {
  const remaining = (connectionCounts.get(userId) ?? 1) - 1;
  if (remaining > 0) {
    connectionCounts.set(userId, remaining);
    return false;
  }
  connectionCounts.delete(userId);
  const redis = getRedis();
  if (!redis) return true;
  try {
    const key = presenceKey(userId);
    const results = await redis.multi().zrem(key, instanceId).zcount(key, Date.now(), "+inf").exec();
    return Number(results?.[1]?.[1] ?? 0) === 0;
  } catch (error) {
    log.warn("Failed to clear presence in Redis", { err: error });
    return true;
  }
}

/** The subset of `userIds` with an open connection on any instance. */
export async function onlineAmong(userIds: string[]) {
  const online = new Set(userIds.filter(isLocallyOnline));
  const redis = getRedis();
  const rest = userIds.filter((id) => !online.has(id));
  if (!redis || rest.length === 0) return online;
  try {
    const now = Date.now();
    const pipeline = redis.pipeline();
    for (const id of rest) pipeline.zcount(presenceKey(id), now, "+inf");
    const results = (await pipeline.exec()) ?? [];
    rest.forEach((id, index) => {
      if (Number(results[index]?.[1] ?? 0) > 0) online.add(id);
    });
  } catch (error) {
    log.warn("Failed to read presence from Redis", { err: error });
  }
  return online;
}

export const isOnline = async (userId: string) => (await onlineAmong([userId])).has(userId);

/** Keeps this instance's entries alive. Returns a function that stops it and removes the entries. */
export function startPresenceHeartbeat() {
  const redis = getRedis();
  if (!redis) return async () => {};
  const beat = async () => {
    if (connectionCounts.size === 0) return;
    const expiresAt = Date.now() + ENTRY_TTL_MS;
    const pipeline = redis.pipeline();
    for (const userId of connectionCounts.keys()) {
      pipeline.zadd(presenceKey(userId), expiresAt, instanceId).pexpire(presenceKey(userId), ENTRY_TTL_MS * 2);
    }
    await pipeline.exec();
  };
  const timer = setInterval(() => {
    beat().catch((error) => log.warn("Presence heartbeat failed", { err: error }));
  }, HEARTBEAT_MS);
  timer.unref();
  return async () => {
    clearInterval(timer);
    if (connectionCounts.size === 0) return;
    const pipeline = redis.pipeline();
    for (const userId of connectionCounts.keys()) pipeline.zrem(presenceKey(userId), instanceId);
    await pipeline.exec().catch(() => undefined);
  };
}

/**
 * Who may see this user's presence: people sharing at least one conversation with no block between them.
 * A stranger must not be able to track when someone is online.
 */
export async function presenceAudience(userId: string) {
  const contacts = await getContactIds(userId);
  const blocked = await blockedAmong(userId, contacts);
  return contacts.filter((id) => !blocked.has(id));
}

export async function presenceSnapshot(userId: string) {
  const audience = await presenceAudience(userId);
  const online = await onlineAmong(audience);
  return audience.filter((id) => online.has(id));
}
