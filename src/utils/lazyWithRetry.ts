import React from 'react';

const CHUNK_RELOAD_GUARD_KEY = 'couchy.chunkReloadedAt';
const CHUNK_RELOAD_COOLDOWN_MS = 15_000;

/** Detects browser errors caused by stale hashed JS chunks after a server rebuild. */
function isChunkLoadError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? '');
  return (
    /Failed to fetch dynamically imported module/i.test(message) ||
    /Importing a module script failed/i.test(message) ||
    /Loading chunk [\w-]+ failed/i.test(message) ||
    /ChunkLoadError/i.test(message)
  );
}

/**
 * Triggers a single safe page reload if a lazy chunk fails after a deploy/rebuild,
 * guarded by a short cooldown so genuine network failures never loop.
 */
function tryReloadForStaleChunk(): boolean {
  try {
    const now = Date.now();
    const lastReload = Number(window.sessionStorage.getItem(CHUNK_RELOAD_GUARD_KEY) || '0');
    if (now - lastReload < CHUNK_RELOAD_COOLDOWN_MS) {
      return false;
    }
    window.sessionStorage.setItem(CHUNK_RELOAD_GUARD_KEY, String(now));
    window.location.reload();
    return true;
  } catch {
    return false;
  }
}

/**
 * Wraps React.lazy for named component exports with automatic stale-chunk reload recovery.
 */
export function lazyNamed<
  TModule extends Record<string, any>,
  TKey extends keyof TModule,
>(
  importer: () => Promise<TModule>,
  exportName: TKey
): React.LazyExoticComponent<TModule[TKey]> {
  return React.lazy(async () => {
    try {
      const mod = await importer();
      return { default: mod[exportName] };
    } catch (error) {
      if (isChunkLoadError(error) && tryReloadForStaleChunk()) {
        // Keep Suspense pending while the browser reloads fresh assets
        return new Promise<{ default: TModule[TKey] }>(() => {});
      }
      throw error;
    }
  });
}

/**
 * Schedules a low-priority background prefetch for a lazy module once the browser is idle.
 */
export function scheduleIdlePrefetch(importer: () => Promise<unknown>, delayMs = 1500): () => void {
  let idleId: number | null = null;
  const timerId = window.setTimeout(() => {
    const run = () => {
      void importer().catch(() => {
        // Ignore speculative prefetch failures; actual navigation handles errors
      });
    };
    if (typeof window.requestIdleCallback === 'function') {
      idleId = window.requestIdleCallback(run, { timeout: 3000 });
    } else {
      run();
    }
  }, delayMs);

  return () => {
    window.clearTimeout(timerId);
    if (idleId !== null && typeof window.cancelIdleCallback === 'function') {
      window.cancelIdleCallback(idleId);
    }
  };
}
