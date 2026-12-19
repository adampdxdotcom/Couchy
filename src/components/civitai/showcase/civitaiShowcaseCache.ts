import { api } from '../../../api/client.ts';
import type { CivitaiShowcaseStateResponse } from '../../../shared/civitaiShowcaseTypes.ts';

type CacheListener = (state: CivitaiShowcaseStateResponse | null) => void;

const CACHE_TTL_MS = 60_000;

let cachedState: CivitaiShowcaseStateResponse | null = null;
let cachedAt = 0;
let inFlightPromise: Promise<CivitaiShowcaseStateResponse> | null = null;
const listeners = new Set<CacheListener>();

function emitState(state: CivitaiShowcaseStateResponse | null): void {
  for (const listener of listeners) {
    listener(state);
  }
}

/** Returns the most recently cached Civitai showcase state, if any. */
export function getCachedCivitaiShowcase(): CivitaiShowcaseStateResponse | null {
  return cachedState;
}

/** Updates the shared cache (e.g. after saving sections or quick-adding an item) and notifies subscribers. */
export function setCachedCivitaiShowcase(state: CivitaiShowcaseStateResponse): void {
  cachedState = state;
  cachedAt = Date.now();
  emitState(state);
}

/** Subscribes to showcase state updates across the Showcase tab and quick-add popovers. */
export function subscribeCivitaiShowcase(listener: CacheListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Loads Civitai showcase state with TTL caching and concurrent-request deduplication. */
export async function loadCivitaiShowcaseState(opts?: {
  force?: boolean;
}): Promise<CivitaiShowcaseStateResponse> {
  const force = Boolean(opts?.force);
  if (!force && cachedState && Date.now() - cachedAt < CACHE_TTL_MS) {
    return cachedState;
  }
  if (!force && inFlightPromise) {
    return inFlightPromise;
  }

  const req = api
    .getCivitaiShowcase()
    .then((data) => {
      cachedState = data;
      cachedAt = Date.now();
      emitState(data);
      return data;
    })
    .finally(() => {
      if (inFlightPromise === req) {
        inFlightPromise = null;
      }
    });

  inFlightPromise = req;
  return req;
}

const scheduleListeners = new Set<() => void>();

/** Notifies Showcase Manager and Release Schedule views to reload showcase schedules. */
export function notifyCivitaiShowcaseSchedulesChanged(): void {
  for (const listener of scheduleListeners) {
    listener();
  }
}

/** Subscribes to showcase schedule list mutations across tabs and popovers. */
export function subscribeCivitaiShowcaseSchedulesChanged(listener: () => void): () => void {
  scheduleListeners.add(listener);
  return () => {
    scheduleListeners.delete(listener);
  };
}

