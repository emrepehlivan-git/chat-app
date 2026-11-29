import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";

/**
 * Shared state through Redis. Runs only with TEST_REDIS_URL (e.g. redis://127.0.0.1:6380/15); the keys
 * it writes are namespaced and expire, but use a database you do not mind sharing.
 */
const url = process.env.TEST_REDIS_URL;

describe("Redis-backed rate limits and presence", { skip: url ? false : "set TEST_REDIS_URL to run" }, () => {
  let limits: typeof import("@/lib/rate-limit");
  let presence: typeof import("@/server/presence");
  let redis: typeof import("@/server/redis");

  before(async () => {
    process.env.REDIS_URL = url;
    limits = await import("@/lib/rate-limit");
    presence = await import("@/server/presence");
    redis = await import("@/server/redis");
  });
  after(async () => {
    await redis?.closeRedis();
    delete process.env.REDIS_URL;
  });

  test("the counter lives in Redis, so it is shared and survives the in-memory map", async () => {
    const key = `test:${randomUUID()}`;
    assert.equal(await limits.hitLimit(key, 2, 5_000), false);
    assert.equal(await limits.hitLimit(key, 2, 5_000), false);
    assert.equal(await limits.hitLimit(key, 2, 5_000), true);
    assert.equal(await redis.getRedis()!.get(redis.redisKey("rl", key)), "3");
    const ttl = await redis.getRedis()!.pttl(redis.redisKey("rl", key));
    assert.ok(ttl > 0 && ttl <= 5_000, "the window expires on its own");
    await limits.resetLimit(key);
    assert.equal(await limits.hitLimit(key, 2, 5_000), false);
  });

  test("an entry from another instance counts as online until it expires", async () => {
    const user = randomUUID();
    const client = redis.getRedis()!;
    const key = redis.redisKey("presence", user);
    assert.equal(await presence.isOnline(user), false);

    await client.zadd(key, Date.now() + 60_000, "another-instance");
    assert.equal(await presence.isOnline(user), true);
    assert.equal(await presence.connect(user), false, "already online elsewhere: no announcement");
    assert.equal(await presence.disconnect(user), false, "still online elsewhere");

    await client.zadd(key, Date.now() - 1, "another-instance");
    assert.equal(await presence.isOnline(user), false, "a dead instance's entry expires");
    assert.equal(await presence.connect(user), true);
    assert.equal(await presence.disconnect(user), true);
    await client.del(key);
  });

  test("onlineAmong answers for many users in one round trip", async () => {
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
    await presence.connect(a);
    await redis.getRedis()!.zadd(redis.redisKey("presence", b), Date.now() + 60_000, "another-instance");
    assert.deepEqual([...(await presence.onlineAmong([a, b, c]))].sort(), [a, b].sort());
    await presence.disconnect(a);
    await redis.getRedis()!.del(redis.redisKey("presence", b));
  });
});
