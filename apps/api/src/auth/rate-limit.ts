import { AppError } from '../lib/errors.js';

interface Bucket {
  hits: number[];
}

/**
 * In-process sliding-window limiter. Adequate for a single host and deliberately simple:
 * a shared cache is not justified yet (docs/06). Limits are keyed by resolved client IP
 * plus a caller-supplied identity so one account cannot be hammered from many paths.
 */
export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly enabled: boolean = true,
  ) {}

  hit(key: string, limit: number, windowMs: number): void {
    if (!this.enabled) return;
    const current = this.now();
    const bucket = this.buckets.get(key) ?? { hits: [] };
    bucket.hits = bucket.hits.filter((t) => current - t < windowMs);
    if (bucket.hits.length >= limit) {
      this.buckets.set(key, bucket);
      throw new AppError(429, 'rate_limited', 'Too many attempts. Try again shortly.');
    }
    bucket.hits.push(current);
    this.buckets.set(key, bucket);
    if (this.buckets.size > 10_000) this.prune(current);
  }

  reset(): void {
    this.buckets.clear();
  }

  private prune(current: number): void {
    for (const [key, bucket] of this.buckets) {
      if (bucket.hits.every((t) => current - t > 3_600_000)) this.buckets.delete(key);
    }
  }
}
