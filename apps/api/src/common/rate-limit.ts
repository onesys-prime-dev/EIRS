import { AppError } from '@eirs/shared';

/**
 * Fixed-window counters in memory (SEC-AU-4, WEB-2). One API process per server in v1; if the
 * API is ever scaled out, move this to a shared store before doing so.
 */
export class RateLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  /** Throws RATE_LIMITED when the key has used up its window. */
  hit(key: string, now = Date.now()): void {
    const h = this.hits.get(key);
    if (!h || h.resetAt <= now) {
      this.hits.set(key, { count: 1, resetAt: now + this.windowMs });
      if (this.hits.size > 50_000) this.sweep(now);
      return;
    }
    h.count += 1;
    if (h.count > this.limit) {
      const retryAfter = Math.ceil((h.resetAt - now) / 1000);
      throw new AppError('RATE_LIMITED', undefined, undefined, { retryAfter });
    }
  }

  private sweep(now: number): void {
    for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
  }
}
