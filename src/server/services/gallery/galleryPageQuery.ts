import { db } from '../../db.ts';
import { collapseSeriesInGalleryPool } from '../seriesService.ts';
import {
  getOrBuildCollapsedGalleryPool,
  getOrBuildHydratedGalleryPool,
} from '../galleryPoolCache.ts';
import { hydrateImageRecords } from './galleryImageHydrator.ts';
import { matchesBooleanQuery } from './galleryBooleanSearch.ts';
import type { GalleryFilterState, ImageRecord } from '../../../shared/types.ts';

export interface GalleryQueryPageParams extends Partial<GalleryFilterState> {
  page?: number;
  pageSize?: number;
}

export interface GalleryQueryPageResult {
  items: ImageRecord[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

/** Loads all non-missing, non-reference gallery image rows with ratings and metadata. */
function loadRawActiveGalleryRows(): any[] {
  return db
    .prepare(
      `
      SELECT
        i.*,
        r.rating, r.is_favorite, r.is_rejected, r.is_archived, r.notes, r.favorited_at,
        m.positive_prompt, m.negative_prompt, m.seed, m.steps, m.cfg, m.sampler,
        m.scheduler, m.denoise, m.batch_size, m.batch_index, m.generation_date,
        m.checkpoint_name, m.checkpoint_hash, m.vae_name
      FROM images i
      LEFT JOIN ratings r ON r.content_hash = i.content_hash
      LEFT JOIN image_metadata m ON m.image_id = i.id
      WHERE i.is_missing = 0
        AND COALESCE(i.is_uploaded_reference, 0) = 0
    `
    )
    .all() as any[];
}

/** Normalizes a model/checkpoint path to a lowercase stem without extension. */
function normalizeModelKey(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .pop()!
    .replace(/\.(safetensors|ckpt|pt|pth|bin|gguf)$/i, '')
    .toLowerCase();
}

/** Sorts gallery items in-place according to one of the 9 supported sort modes. */
function sortGalleryItems(items: ImageRecord[], sortBy: string): void {
  items.sort((a, b) => {
    switch (sortBy) {
      case 'oldest':
        return a.fileMtime.localeCompare(b.fileMtime);
      case 'rating_desc':
        return b.rating - a.rating || b.fileMtime.localeCompare(a.fileMtime);
      case 'rating_asc':
        return a.rating - b.rating || b.fileMtime.localeCompare(a.fileMtime);
      case 'filename':
        return a.filename.localeCompare(b.filename);
      case 'filesize':
        return b.fileSize - a.fileSize;
      case 'checkpoint':
        return (a.checkpointName || 'zzz').localeCompare(b.checkpointName || 'zzz');
      case 'most_used_lora':
        return b.loras.length - a.loras.length || b.fileMtime.localeCompare(a.fileMtime);
      case 'recently_favorited':
        return (b.favoritedAt || '').localeCompare(a.favoritedAt || '');
      case 'newest':
      default:
        return b.fileMtime.localeCompare(a.fileMtime);
    }
  });
}

/**
 * Queries, filters, sorts, and optionally paginates gallery images using a stamp-invalidated
 * server-side collapsed pool cache so page flips and filter changes avoid repeated full scans.
 */
export function queryGalleryImagesPage(filters: GalleryQueryPageParams): GalleryQueryPageResult {
  const hasTextSearch = Boolean(filters.query && filters.query.trim());
  const rejectedMode = filters.rejectedMode || 'exclude';
  const archivedMode = filters.archivedMode || 'exclude';

  let items: ImageRecord[];
  if (filters.collectionId) {
    // Collections curate individual photos, so keep members uncollapsed even if they belong to a stack
    const hydratedPool = getOrBuildHydratedGalleryPool(hasTextSearch, () =>
      hydrateImageRecords(loadRawActiveGalleryRows(), { includeVisualTags: hasTextSearch })
    );
    items = hydratedPool.filter((i) => {
      if (rejectedMode === 'exclude' && i.isRejected) return false;
      if (rejectedMode === 'only' && !i.isRejected) return false;
      if (archivedMode === 'exclude' && i.isArchived) return false;
      if (archivedMode === 'only' && !i.isArchived) return false;
      return true;
    });
  } else {
    const collapsedKey = `${rejectedMode}|${archivedMode}|${hasTextSearch ? 'vt1' : 'vt0'}`;
    const baseCollapsedPool = getOrBuildCollapsedGalleryPool(collapsedKey, () => {
      const hydratedPool = getOrBuildHydratedGalleryPool(hasTextSearch, () =>
        hydrateImageRecords(loadRawActiveGalleryRows(), { includeVisualTags: hasTextSearch })
      );

      let filtered = hydratedPool;
      if (rejectedMode === 'exclude') filtered = filtered.filter((i) => !i.isRejected);
      else if (rejectedMode === 'only') filtered = filtered.filter((i) => i.isRejected);

      if (archivedMode === 'exclude') filtered = filtered.filter((i) => !i.isArchived);
      else if (archivedMode === 'only') filtered = filtered.filter((i) => i.isArchived);

      return collapseSeriesInGalleryPool(filtered);
    });

    // Shallow-copy so downstream filtering/sorting never mutates the cached pool
    items = baseCollapsedPool.slice();
  }

  if (filters.favoritesOnly) {
    items = items.filter((i) => i.isFavorite);
  }
  if (filters.minRating && filters.minRating > 0) {
    items = items.filter((i) => i.rating >= filters.minRating!);
  }
  if (filters.checkpoint) {
    const ck = filters.checkpoint.toLowerCase();
    items = items.filter((i) => (i.checkpointName || '').toLowerCase() === ck);
  }
  if (filters.modelName && filters.modelName.trim()) {
    const targetKey = normalizeModelKey(filters.modelName);
    // Bulk gallery hydration omits image_models rows for speed, so look up model_name links directly
    const matchedModelImageIds = new Set<number>();
    const modelRows = db
      .prepare('SELECT image_id AS imageId, model_name AS modelName FROM image_models')
      .all() as { imageId: number; modelName: string }[];
    for (const mr of modelRows) {
      if (mr.modelName && normalizeModelKey(mr.modelName) === targetKey) {
        matchedModelImageIds.add(Number(mr.imageId));
      }
    }
    items = items.filter(
      (i) =>
        matchedModelImageIds.has(i.id) ||
        (i.checkpointName && normalizeModelKey(i.checkpointName) === targetKey) ||
        i.models.some((m) => normalizeModelKey(m.modelName) === targetKey)
    );
  }
  if (filters.workflowId !== undefined && filters.workflowId !== null) {
    const wfId = Number(filters.workflowId);
    items = items.filter((i) => i.workflowId === wfId);
  }
  if (filters.dependencyStatus) {
    items = items.filter((i) => i.dependencyStatus === filters.dependencyStatus);
  }
  if (filters.civitaiShareMode) {
    const mode = filters.civitaiShareMode;
    items = items.filter((i) => {
      const s = i.civitaiShareSummary;
      if (!s) return false;
      if (mode === 'shared') return true;
      if (mode === 'draft') return s.status === 'draft';
      if (mode === 'scheduled') return s.status === 'scheduled';
      if (mode === 'published') return s.status === 'published';
      if (mode === 'has_activity') return s.hasActivity;
      if (mode === 'unseen_activity') return s.hasUnseenActivity;
      return true;
    });
  }
  if (filters.collectionId) {
    items = items.filter((i) => i.collections.some((c) => c.id === filters.collectionId));
  }
  if (filters.tagIds && filters.tagIds.length > 0) {
    items = items.filter((i) =>
      filters.tagIds!.every((tid) => i.tags.some((t) => t.id === tid))
    );
  }
  if (filters.dateFrom) {
    items = items.filter((i) => i.fileMtime >= filters.dateFrom!);
  }
  if (filters.dateTo) {
    items = items.filter((i) => i.fileMtime.slice(0, 10) <= filters.dateTo!);
  }

  // Multi-LoRA filtering (ANY vs ALL + optional strength range)
  if (filters.loras && filters.loras.length > 0) {
    const selectedLoras = filters.loras.map((l) => l.toLowerCase());
    const mode = filters.loraMatchMode || 'ALL';
    items = items.filter((img) => {
      const checkLora = (targetLora: string) =>
        img.loras.some((il) => {
          const nameMatches = il.loraName.toLowerCase() === targetLora;
          if (!nameMatches) return false;
          if (filters.minLoraStrength !== null && filters.minLoraStrength !== undefined) {
            if (il.modelStrength < filters.minLoraStrength) return false;
          }
          if (filters.maxLoraStrength !== null && filters.maxLoraStrength !== undefined) {
            if (il.modelStrength > filters.maxLoraStrength) return false;
          }
          return true;
        });

      return mode === 'ALL'
        ? selectedLoras.every(checkLora)
        : selectedLoras.some(checkLora);
    });
  }

  // Multi-Character filtering (ANY vs ALL)
  if (filters.characterIds && filters.characterIds.length > 0) {
    const mode = filters.characterMatchMode || 'ALL';
    const includeSuggested = Boolean(filters.includeSuggestedCharacters);
    items = items.filter((img) => {
      const validCharIds = new Set(
        img.characters
          .filter((c) => c.status === 'confirmed' || (includeSuggested && c.status === 'suggested'))
          .map((c) => c.characterId)
      );
      return mode === 'ALL'
        ? filters.characterIds!.every((cid) => validCharIds.has(cid))
        : filters.characterIds!.some((cid) => validCharIds.has(cid));
    });
  }

  // Boolean / Universal Search Query
  if (filters.query && filters.query.trim()) {
    items = items.filter((img) => matchesBooleanQuery(img, filters.query!));
  }

  sortGalleryItems(items, filters.sortBy || 'newest');

  const total = items.length;
  const hasPagination =
    typeof filters.page === 'number' && Number.isFinite(filters.page) && filters.page >= 1;

  let page = 1;
  let pageSize = total;
  let totalPages = 1;

  if (hasPagination) {
    const requestedPageSize =
      typeof filters.pageSize === 'number' && Number.isFinite(filters.pageSize)
        ? Math.min(500, Math.max(1, Math.floor(filters.pageSize)))
        : 48;
    pageSize = requestedPageSize;
    totalPages = Math.max(1, Math.ceil(total / pageSize));
    page = Math.min(Math.max(1, Math.floor(filters.page!)), totalPages);
    const startIdx = (page - 1) * pageSize;
    items = items.slice(startIdx, startIdx + pageSize);
  } else if (typeof filters.limit === 'number' && filters.limit > 0 && items.length > filters.limit) {
    // Optional result cap for lightweight scoped views (e.g., Workflow detail or Compare picker)
    items = items.slice(0, Math.floor(filters.limit));
    pageSize = items.length;
  }

  // Strip Inspector-only visualTags from bulk list responses without mutating cached records
  const sanitized = hasTextSearch
    ? items.map((item) =>
        item.visualTags && item.visualTags.length > 0 ? { ...item, visualTags: [] } : item
      )
    : items;

  return {
    items: sanitized,
    total,
    page,
    pageSize,
    totalPages,
  };
}

/** Queries and filters images according to GalleryFilterState (unpaginated convenience wrapper). */
export function queryGalleryImages(filters: Partial<GalleryFilterState>): ImageRecord[] {
  return queryGalleryImagesPage(filters).items;
}
