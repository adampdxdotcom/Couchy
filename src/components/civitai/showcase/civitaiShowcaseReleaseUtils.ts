import type { CivitaiShowcaseCatalogItem } from '../../../shared/civitaiShowcaseTypes.ts';

/** Two-minute safety buffer after the latest scheduled item so Civitai finishes publishing it first. */
export const SHOWCASE_RELEASE_BUFFER_MS = 2 * 60 * 1000;

export interface ShowcaseReleaseLock {
  unreleasedItems: CivitaiShowcaseCatalogItem[];
  latestItem: CivitaiShowcaseCatalogItem;
  latestReleaseMs: number;
  latestReleaseIso: string;
  earliestAllowedMs: number;
  earliestAllowedIso: string;
}

/** Returns true if a catalog item is still scheduled for a future release time. */
export function isCatalogItemUnreleased(
  item: CivitaiShowcaseCatalogItem | undefined,
  nowMs = Date.now()
): boolean {
  if (!item || item.status !== 'scheduled' || !item.scheduledAt) return false;
  const ms = Date.parse(item.scheduledAt);
  return Number.isFinite(ms) && ms > nowMs;
}

/**
 * Computes the earliest allowed showcase publish time when a section contains
 * unreleased scheduled photos or models (`latest scheduledAt + 2 minutes`).
 */
export function getShowcaseReleaseLock(
  itemIds: number[],
  catalogItems: CivitaiShowcaseCatalogItem[],
  nowMs = Date.now()
): ShowcaseReleaseLock | null {
  if (itemIds.length === 0 || catalogItems.length === 0) return null;

  const byId = new Map<number, CivitaiShowcaseCatalogItem>();
  for (const item of catalogItems) {
    byId.set(item.entityId, item);
  }

  const unreleasedItems: CivitaiShowcaseCatalogItem[] = [];
  let latestItem: CivitaiShowcaseCatalogItem | null = null;
  let latestReleaseMs = -Infinity;

  for (const id of itemIds) {
    const item = byId.get(id);
    if (!item || !isCatalogItemUnreleased(item, nowMs)) continue;
    unreleasedItems.push(item);
    const ms = Date.parse(item.scheduledAt!);
    if (ms > latestReleaseMs) {
      latestReleaseMs = ms;
      latestItem = item;
    }
  }

  if (!latestItem || !Number.isFinite(latestReleaseMs)) return null;

  const earliestAllowedMs = latestReleaseMs + SHOWCASE_RELEASE_BUFFER_MS;
  return {
    unreleasedItems,
    latestItem,
    latestReleaseMs,
    latestReleaseIso: new Date(latestReleaseMs).toISOString(),
    earliestAllowedMs,
    earliestAllowedIso: new Date(earliestAllowedMs).toISOString(),
  };
}

/** Compact date-time label for gallery badges and release-lock callouts (e.g. "Dec 20, 3:00 PM"). */
export function formatShortScheduleBadge(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}
