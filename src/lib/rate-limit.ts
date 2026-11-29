import { logger } from "@/lib/logger";
import { getRedis, redisKey } from "@/server/redis";

/**
 * Fixed-window counters. With REDIS_URL they live in Redis and every instance shares them; otherwise in
 * process memory. If Redis is unreachable the in-memory counter is used, so a Redis outage weakens the
 * limits to per-instance ones instead of switching them off.
 */
type Bucket = { count: number; resetAt: number };

const store = globalThis as unknown as { __chatLimits?: Map<string, Bucket> };
const buckets = (store.__chatLimits ??= new Map<string, Bucket>());
const log = logger.child("rate-limit");

function hitLocal(key: string, limit: number, windowMs: number) {
  const now = Date.now();
  if (buckets.size > 10_000) {
    for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k);
  }
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  bucket.count += 1;
  return bucket.count > limit;
}

/** Counts one hit against `key` and returns true when the limit is exceeded. */
export async function hitLimit(key: string, limit: number, windowMs: number) {
  const redis = getRedis();
  if (!redis) return hitLocal(key, limit, windowMs);
  try {
    const name = redisKey("rl", key);
    // SET NX starts the window with its expiry; INCR in the same transaction counts the hit.
    const results = await redis.multi().set(name, 0, "PX", windowMs, "NX").incr(name).exec();
    const count = Number(results?.[1]?.[1]);
    if (!Number.isFinite(count)) throw results?.[1]?.[0] ?? new Error("Unexpected Redis reply");
    return count > limit;
  } catch (error) {
    log.warn("Redis rate limit unavailable, using the in-memory counter", { err: error });
    return hitLocal(key, limit, windowMs);
  }
}

export async function resetLimit(key: string) {
  buckets.delete(key);
  const redis = getRedis();
  if (!redis) return;
  try {
    await redis.del(redisKey("rl", key));
  } catch (error) {
    log.warn("Failed to reset a Redis rate limit", { err: error });
  }
}
