// Single-process fixed-window counter. Running several instances requires a shared store such as Redis.
type Bucket = { count: number; resetAt: number };

const store = globalThis as unknown as { __chatLimits?: Map<string, Bucket> };
const buckets = (store.__chatLimits ??= new Map<string, Bucket>());

export function hitLimit(key: string, limit: number, windowMs: number) {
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

export function resetLimit(key: string) {
  buckets.delete(key);
}
