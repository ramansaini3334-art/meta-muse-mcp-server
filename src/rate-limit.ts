/**
 * Tiny in-memory sliding-window rate limiter.
 *
 * No persistence, no external store — state lives only for the life of the
 * process. Intended as a safety net in front of a paid upstream API, not as
 * a distributed limiter. Two scopes are enforced:
 *   1. per-IP across all MCP requests, and
 *   2. per-IP + per-tool for tool calls.
 *
 * Nothing sensitive is stored: keys are client IPs and tool names only.
 */

export interface LimitCheck {
  allowed: boolean;
  /** Milliseconds to wait before retrying (0 when allowed). */
  retryAfterMs: number;
}

interface Bucket {
  timestamps: number[];
}

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly windowMs: number;
  private readonly maxPerWindow: number;

  constructor(windowMs: number, maxPerWindow: number) {
    this.windowMs = windowMs;
    this.maxPerWindow = maxPerWindow;
  }

  check(key: string, now = Date.now()): LimitCheck {
    let bucket = this.buckets.get(key);
    if (bucket === undefined) {
      bucket = { timestamps: [] };
      this.buckets.set(key, bucket);
    }

    const cutoff = now - this.windowMs;
    // Drop timestamps outside the window (and prune empty buckets lazily).
    bucket.timestamps = bucket.timestamps.filter((t) => t > cutoff);

    if (bucket.timestamps.length >= this.maxPerWindow) {
      const oldest = bucket.timestamps[0] as number;
      return { allowed: false, retryAfterMs: oldest + this.windowMs - now };
    }

    bucket.timestamps.push(now);
    // Opportunistic cleanup so the map cannot grow without bound.
    if (this.buckets.size > 10000) {
      for (const [k, b] of this.buckets) {
        if (b.timestamps.length === 0) this.buckets.delete(k);
      }
    }
    return { allowed: true, retryAfterMs: 0 };
  }
}
