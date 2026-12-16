import type { Request } from 'express';

export interface AuthRateLimiterOptions {
  windowMs?: number;
  maxFailures?: number;
  maxEntries?: number;
  cleanupIntervalMs?: number;
  now?: () => number;
}

interface FailureRecord {
  count: number;
  resetAt: number;
}

const DEFAULT_WINDOW_MS = 15 * 60 * 1000;
const DEFAULT_MAX_FAILURES = 15;
const DEFAULT_MAX_ENTRIES = 5000;
const DEFAULT_CLEANUP_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Resolves the client IP using Express's `req.ip` (which respects `trust proxy`
 * when configured and otherwise falls back to the direct socket address).
 * Never reads raw `X-Forwarded-For` directly so callers cannot spoof keys.
 */
export function getRateLimitClientKey(req: Request): string {
  const raw = (req.ip || req.socket?.remoteAddress || 'unknown').trim();
  if (!raw) return 'unknown';
  return raw.startsWith('::ffff:') ? raw.slice('::ffff:'.length) : raw;
}

/**
 * Creates a bounded, self-cleaning in-memory rate limiter for failed auth attempts.
 */
export function createAuthRateLimiter(options: AuthRateLimiterOptions = {}) {
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const maxFailures = options.maxFailures ?? DEFAULT_MAX_FAILURES;
  const maxEntries = Math.max(1, options.maxEntries ?? DEFAULT_MAX_ENTRIES);
  const cleanupIntervalMs = options.cleanupIntervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS;
  const nowFn = options.now ?? Date.now;

  // Map preserves insertion order, allowing O(1) oldest-entry eviction if capped
  const failedAttempts = new Map<string, FailureRecord>();

  function pruneExpired(now = nowFn()): number {
    let removed = 0;
    for (const [key, entry] of failedAttempts) {
      if (now > entry.resetAt) {
        failedAttempts.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  function evictIfFull(now: number): void {
    if (failedAttempts.size < maxEntries) return;
    pruneExpired(now);
    while (failedAttempts.size >= maxEntries) {
      const oldestKey = failedAttempts.keys().next().value;
      if (oldestKey === undefined) break;
      failedAttempts.delete(oldestKey);
    }
  }

  function isRateLimited(req: Request): boolean {
    const key = getRateLimitClientKey(req);
    const entry = failedAttempts.get(key);
    if (!entry) return false;
    if (nowFn() > entry.resetAt) {
      failedAttempts.delete(key);
      return false;
    }
    return entry.count >= maxFailures;
  }

  function recordFailedAttempt(req: Request): void {
    const key = getRateLimitClientKey(req);
    const now = nowFn();
    const entry = failedAttempts.get(key);

    if (!entry) {
      evictIfFull(now);
      failedAttempts.set(key, { count: 1, resetAt: now + windowMs });
      return;
    }

    if (now > entry.resetAt) {
      // Re-insert so refreshed entries sit at the newest end of the Map
      failedAttempts.delete(key);
      failedAttempts.set(key, { count: 1, resetAt: now + windowMs });
      return;
    }

    entry.count += 1;
  }

  function clearFailedAttempts(req: Request): void {
    failedAttempts.delete(getRateLimitClientKey(req));
  }

  function reset(): void {
    failedAttempts.clear();
  }

  let cleanupTimer: ReturnType<typeof setInterval> | null = null;
  if (cleanupIntervalMs > 0) {
    cleanupTimer = setInterval(() => {
      pruneExpired();
    }, cleanupIntervalMs);
    // Avoid blocking process or test runner shutdown
    cleanupTimer.unref?.();
  }

  function stop(): void {
    if (cleanupTimer) {
      clearInterval(cleanupTimer);
      cleanupTimer = null;
    }
  }

  return {
    isRateLimited,
    recordFailedAttempt,
    clearFailedAttempts,
    pruneExpired,
    reset,
    stop,
    get size() {
      return failedAttempts.size;
    },
  };
}
