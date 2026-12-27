import { getTaggerSettings } from '../visualTaggerService.ts';
import { enrichSingleImageWithSeries } from '../seriesService.ts';
import {
  summarizeCivitaiDraftRows,
  type ImageCivitaiDraftRow,
} from '../civitai/sync/civitaiDraftStatsMapper.ts';
import {
  buildLoraModelResolver,
  loadBulkImageLookups,
  loadSingleImageLookups,
} from './galleryHydrationLookups.ts';
import type {
  DependencyStatus,
  ImageCharacterLink,
  ImageCollectionItem,
  ImageLoraRecord,
  ImageModelDependency,
  ImageRecord,
  ImageTagItem,
  ProvenanceSource,
  VisualTagItem,
} from '../../../shared/types.ts';

/** Raw SQLite row returned by gallery image queries (images + ratings + image_metadata). */
export interface HydratableImageRow {
  id: number;
  content_hash: string;
  relative_path: string;
  filename: string;
  file_size: number;
  width: number;
  height: number;
  format: string;
  created_at: string;
  file_mtime: string;
  is_missing: number;
  is_uploaded_reference?: number | null;
  dependency_status: DependencyStatus;
  rating?: number | null;
  is_favorite?: number | null;
  is_rejected?: number | null;
  is_archived?: number | null;
  notes?: string | null;
  favorited_at?: string | null;
  positive_prompt?: string | null;
  negative_prompt?: string | null;
  seed?: string | null;
  steps?: number | null;
  cfg?: number | null;
  sampler?: string | null;
  scheduler?: string | null;
  denoise?: number | null;
  batch_size?: number | null;
  batch_index?: number | null;
  generation_date?: string | null;
  checkpoint_name?: string | null;
  checkpoint_hash?: string | null;
  vae_name?: string | null;
  missing_fields_json?: string | null;
  provenance_json?: string | null;
}

export interface HydrationLookups {
  lorasByImageId: Map<number, ImageLoraRecord[]>;
  modelsByImageId: Map<number, ImageModelDependency[]>;
  charsByHash: Map<string, ImageCharacterLink[]>;
  tagsByHash: Map<string, ImageTagItem[]>;
  visualTagsByHash: Map<string, VisualTagItem[]>;
  colsByHash: Map<string, ImageCollectionItem[]>;
  wfByImageId: Map<number, { id: number; hasVisual: boolean; hasApi: boolean }>;
  randomRollImageIds: Set<number>;
  civitaiDraftsByImageId: Map<number, ImageCivitaiDraftRow[]>;
  civitaiDraftsByHash: Map<string, ImageCivitaiDraftRow[]>;
}

/** Merges Civitai draft rows matched by image_id or content_hash into one summary. */
function buildCivitaiShareSummary(
  imageId: number,
  contentHash: string,
  lookups: HydrationLookups
) {
  const byId = lookups.civitaiDraftsByImageId.get(imageId) || [];
  const byHash = lookups.civitaiDraftsByHash.get(contentHash) || [];
  if (byId.length === 0 && byHash.length === 0) return null;

  const mergedMap = new Map<number, ImageCivitaiDraftRow>();
  for (const d of byId) mergedMap.set(Number(d.id), d);
  for (const d of byHash) mergedMap.set(Number(d.id), d);
  return summarizeCivitaiDraftRows(Array.from(mergedMap.values()));
}

/** Maps a raw database image row plus hydrated relation maps into an ImageRecord. */
function mapRowToImageRecord(
  r: HydratableImageRow,
  lookups: HydrationLookups,
  isSingleDetail: boolean
): ImageRecord {
  const wf = lookups.wfByImageId.get(r.id);

  let missingFields: string[] = [];
  let provenance: Record<string, ProvenanceSource> = {};
  if (isSingleDetail) {
    try {
      missingFields = r.missing_fields_json ? JSON.parse(r.missing_fields_json) : [];
    } catch {
      missingFields = [];
    }
    try {
      provenance = r.provenance_json ? JSON.parse(r.provenance_json) : {};
    } catch {
      provenance = {};
    }
  }

  const hashParam = r.content_hash ? `?h=${String(r.content_hash).slice(0, 12)}` : '';

  return {
    id: r.id,
    contentHash: r.content_hash,
    relativePath: r.relative_path,
    filename: r.filename,
    fileSize: r.file_size,
    width: r.width,
    height: r.height,
    format: r.format,
    createdAt: r.created_at,
    fileMtime: r.file_mtime,
    isMissing: Boolean(r.is_missing),
    isUploadedReference: Boolean(r.is_uploaded_reference),
    isRandomRoll: lookups.randomRollImageIds.has(r.id),
    thumbnailUrl: `/api/images/${r.id}/thumbnail${hashParam}`,
    originalUrl: `/api/images/${r.id}/file`,
    dependencyStatus: r.dependency_status,
    rating: Number(r.rating || 0),
    isFavorite: Boolean(r.is_favorite),
    isRejected: Boolean(r.is_rejected),
    isArchived: Boolean(r.is_archived),
    notes: r.notes || '',
    favoritedAt: r.favorited_at || null,
    positivePrompt: r.positive_prompt ?? null,
    negativePrompt: r.negative_prompt ?? null,
    seed: r.seed ?? null,
    steps: r.steps ?? null,
    cfg: r.cfg ?? null,
    sampler: r.sampler ?? null,
    scheduler: r.scheduler ?? null,
    denoise: r.denoise ?? null,
    batchSize: r.batch_size ?? null,
    batchIndex: r.batch_index ?? null,
    generationDate: r.generation_date ?? null,
    checkpointName: r.checkpoint_name ?? null,
    checkpointHash: r.checkpoint_hash ?? null,
    vaeName: r.vae_name ?? null,
    missingFields,
    provenance,
    hasVisualWorkflow: Boolean(wf?.hasVisual),
    hasApiWorkflow: Boolean(wf?.hasApi),
    workflowId: wf?.id ?? null,
    loras: lookups.lorasByImageId.get(r.id) || [],
    models: lookups.modelsByImageId.get(r.id) || [],
    characters: lookups.charsByHash.get(r.content_hash) || [],
    tags: lookups.tagsByHash.get(r.content_hash) || [],
    visualTags: lookups.visualTagsByHash.get(r.content_hash) || [],
    collections: lookups.colsByHash.get(r.content_hash) || [],
    civitaiShareSummary: buildCivitaiShareSummary(r.id, r.content_hash, lookups),
  };
}

/**
 * Hydrates full ImageRecord objects from database rows using targeted single-row queries
 * or batched bulk queries (avoiding N+1 lookups and large workflow JSON blobs).
 */
export function hydrateImageRecords(
  rows: HydratableImageRow[],
  options?: { includeVisualTags?: boolean }
): ImageRecord[] {
  if (rows.length === 0) return [];

  const visualTaggerEnabled = getTaggerSettings().enabled;
  const shouldLoadBulkVisualTags = visualTaggerEnabled && options?.includeVisualTags !== false;
  const resolveModel = buildLoraModelResolver();

  const lookups: HydrationLookups = {
    lorasByImageId: new Map(),
    modelsByImageId: new Map(),
    charsByHash: new Map(),
    tagsByHash: new Map(),
    visualTagsByHash: new Map(),
    colsByHash: new Map(),
    wfByImageId: new Map(),
    randomRollImageIds: new Set(),
    civitaiDraftsByImageId: new Map(),
    civitaiDraftsByHash: new Map(),
  };

  const isSingleDetail = rows.length === 1;
  if (isSingleDetail) {
    loadSingleImageLookups(rows[0], lookups, resolveModel, visualTaggerEnabled);
  } else {
    loadBulkImageLookups(lookups, resolveModel, shouldLoadBulkVisualTags);
  }

  return rows
    .map((row) => mapRowToImageRecord(row, lookups, isSingleDetail))
    .map((img) => (isSingleDetail ? enrichSingleImageWithSeries(img) : img));
}
