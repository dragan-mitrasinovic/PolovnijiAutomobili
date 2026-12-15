export class RateLimiter {
  // Reinsert on each take so the first key is the least recently used.
  private readonly buckets = new Map<string, { tokens: number; at: number; window: number }>();
  private lastSweep: number;

  constructor(
    private readonly clock: () => number = Date.now,
    private readonly maxKeys = 20_000,
  ) {
    this.lastSweep = clock();
  }

  get size(): number {
    return this.buckets.size;
  }

  take(key: string, capacity: number, windowMs: number): boolean {
    const now = this.clock();
    if (now - this.lastSweep >= 60_000) this.sweep(now);
    let bucket = this.buckets.get(key);
    if (bucket) this.buckets.delete(key);
    else bucket = { tokens: capacity, at: now, window: windowMs };
    bucket.tokens = Math.min(capacity, bucket.tokens + ((now - bucket.at) / windowMs) * capacity);
    bucket.at = now;
    bucket.window = windowMs;
    this.buckets.set(key, bucket);
    while (this.buckets.size > this.maxKeys) this.buckets.delete(this.buckets.keys().next().value!);
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
  }

  // Idle buckets are full again after one window.
  private sweep(now: number): void {
    this.lastSweep = now;
    for (const [key, b] of this.buckets) if (now - b.at >= b.window) this.buckets.delete(key);
  }
}
