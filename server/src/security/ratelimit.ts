/**
 * Lightweight sliding-window counter (two fixed buckets, weighted). O(1) memory per key.
 */
export class SlidingWindowLimiter {
  private buckets = new Map<string, { start: number; cur: number; prev: number }>();
  constructor(private readonly windowMs = 60_000) {}

  private state(key: string, now: number) {
    let s = this.buckets.get(key);
    if (!s) {
      s = { start: now - (now % this.windowMs), cur: 0, prev: 0 };
      this.buckets.set(key, s);
    }
    const elapsedWindows = Math.floor((now - s.start) / this.windowMs);
    if (elapsedWindows >= 1) {
      s.prev = elapsedWindows === 1 ? s.cur : 0;
      s.cur = 0;
      s.start += elapsedWindows * this.windowMs;
    }
    return s;
  }

  /** Current estimated count in the trailing window. */
  count(key: string, now = Date.now()): number {
    const s = this.state(key, now);
    const weight = 1 - (now - s.start) / this.windowMs;
    return s.cur + s.prev * weight;
  }

  /** Returns true and records a hit when under the limit. limit <= 0 means unlimited. */
  tryHit(key: string, limit: number, now = Date.now()): boolean {
    if (limit <= 0) {
      this.state(key, now).cur++;
      return true;
    }
    if (this.count(key, now) >= limit) return false;
    this.state(key, now).cur++;
    return true;
  }

  hit(key: string, now = Date.now()): void {
    this.state(key, now).cur++;
  }

  /** Remove idle keys to avoid unbounded growth. */
  sweep(now = Date.now()): void {
    for (const [k, s] of this.buckets) {
      if (now - s.start > this.windowMs * 2) this.buckets.delete(k);
    }
  }

  size(): number {
    return this.buckets.size;
  }
}

/** Brute-force protection with exponential lockout per key (IP and username). */
export class LoginGuard {
  private entries = new Map<string, { failures: number; lockedUntil: number; last: number }>();
  constructor(private readonly maxFailures = 5, private readonly baseLockMs = 60_000, private readonly maxLockMs = 60 * 60_000) {}

  lockedFor(key: string, now = Date.now()): number {
    const e = this.entries.get(key);
    if (!e) return 0;
    return Math.max(0, e.lockedUntil - now);
  }

  fail(key: string, now = Date.now()): void {
    const e = this.entries.get(key) ?? { failures: 0, lockedUntil: 0, last: now };
    e.failures++;
    e.last = now;
    if (e.failures >= this.maxFailures) {
      const exp = e.failures - this.maxFailures;
      e.lockedUntil = now + Math.min(this.maxLockMs, this.baseLockMs * 2 ** exp);
    }
    this.entries.set(key, e);
  }

  success(key: string): void {
    this.entries.delete(key);
  }

  sweep(now = Date.now()): void {
    for (const [k, e] of this.entries) {
      if (e.lockedUntil < now && now - e.last > this.maxLockMs) this.entries.delete(k);
    }
  }
}
