import { db } from '../../db.ts';
import { getTaggerSettings } from '../visualTaggerService.ts';
import { enrichSingleImageWithSeries } from '../seriesService.ts';
import {
  summarizeCivitaiDraftRows,
  type ImageCivitaiDraftRow,
} from '../civitai/civitaiDraftStatsMapper.ts';
import type {
  DependencyStatus,
  ImageCharacterLink,
  ImageCollectionItem,
  ImageLoraRecord,
  ImageModelDependency,
  ImageRecord,
  ImageTagItem,
  LoraCategory,
  ProvenanceSource,
  VisualTagItem,
} from '../../../shared/types.ts';

interface ModelLookupRow {
  id: number;
  lowerFilename: string;
  name: string | null;
  nickname: string | null;
  lora_category: string;
  is_installed: number;
  download_file_path: string | null;
}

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

interface RawImageLoraRow {
  id: number;
  imageId: number;
  modelId: number | null;
  loraName: string;
  loraPath: string | null;
  loraHash: string | null;
  modelStrength: number;
  clipStrength: number;
  nodeId: string | null;
  nodeType: string | null;
  provenance: ProvenanceSource;
}

interface RawWorkflowPresenceRow {
  imageId?: number;
  id: number;
  hasVisual: number;
  hasApi: number;
}

interface HydrationLookups {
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

/** Builds an in-memory resolver mapping LoRA rows to installed model metadata. */
function buildLoraModelResolver() {
  const modelRows = db
    .prepare(
      'SELECT id, LOWER(filename) AS lowerFilename, name, nickname, lora_category, is_installed, download_file_path FROM models'
    )
    .all() as ModelLookupRow[];

  const modelById = new Map<number, ModelLookupRow>();
  const modelByLowerName = new Map<string, ModelLookupRow>();
  for (const m of modelRows) {
    modelById.set(m.id, m);
    modelByLowerName.set(m.lowerFilename, m);
  }

  return (lora: { modelId?: number | null; loraName?: string | null }) => {
    if (lora.modelId) {
      const byId = modelById.get(lora.modelId);
      if (byId) return byId;
    }
    const normalized = String(lora.loraName || '').replace(/\\/g, '/').toLowerCase();
    if (!normalized) return undefined;
    const exact = modelByLowerName.get(normalized);
    if (exact) return exact;
    const baseName = normalized.split('/').pop() || normalized;
    return modelByLowerName.get(baseName);
  };
}

function enrichLoraRow(
  lora: RawImageLoraRow,
  resolveModel: ReturnType<typeof buildLoraModelResolver>
): ImageLoraRecord {
  const m = resolveModel(lora);
  const isInstalled = Boolean(m?.is_installed);
  return {
    ...lora,
    loraCategory: (m?.lora_category || 'unclassified') as LoraCategory,
    displayName: m?.name || null,
    nickname: m?.nickname || null,
    isInstalled,
    isDownloadedPendingImport: Boolean(!isInstalled && m?.download_file_path),
  };
}

/** Targeted hydration path for single-image detail requests (includes models & visual tags). */
function loadSingleImageLookups(
  single: HydratableImageRow,
  lookups: HydrationLookups,
  resolveModel: ReturnType<typeof buildLoraModelResolver>,
  visualTaggerEnabled: boolean
): void {
  const rawLoras = db
    .prepare(
      `SELECT
         id, image_id AS imageId, model_id AS modelId, lora_name AS loraName,
         lora_path AS loraPath, lora_hash AS loraHash,
         model_strength AS modelStrength, clip_strength AS clipStrength,
         node_id AS nodeId, node_type AS nodeType, provenance
       FROM image_loras
       WHERE image_id = ?`
    )
    .all(single.id) as RawImageLoraRow[];
  lookups.lorasByImageId.set(
    single.id,
    rawLoras.map((l) => enrichLoraRow(l, resolveModel))
  );

  lookups.modelsByImageId.set(
    single.id,
    db
      .prepare(
        `SELECT
           id, image_id AS imageId, model_id AS modelId, model_name AS modelName,
           model_type AS modelType, model_hash AS modelHash,
           node_id AS nodeId, node_type AS nodeType, provenance, status
         FROM image_models
         WHERE image_id = ?`
      )
      .all(single.id) as ImageModelDependency[]
  );

  lookups.charsByHash.set(
    single.content_hash,
    db
      .prepare(
        `SELECT
           ic.id, ic.character_id AS characterId, c.name AS characterName,
           ic.status, ic.source, ic.confidence, ic.match_reason AS matchReason,
           ic.appearance_label AS appearanceLabel
         FROM image_characters ic
         JOIN characters c ON c.id = ic.character_id
         WHERE ic.image_content_hash = ? AND ic.status != 'rejected'
         ORDER BY CASE WHEN ic.status = 'confirmed' THEN 0 ELSE 1 END, c.name ASC`
      )
      .all(single.content_hash) as ImageCharacterLink[]
  );

  lookups.tagsByHash.set(
    single.content_hash,
    db
      .prepare(
        `SELECT t.id, t.name, t.color
         FROM image_tags it
         JOIN tags t ON t.id = it.tag_id
         WHERE it.image_content_hash = ?
         ORDER BY t.name ASC`
      )
      .all(single.content_hash) as ImageTagItem[]
  );

  if (visualTaggerEnabled) {
    lookups.visualTagsByHash.set(
      single.content_hash,
      db
        .prepare(
          `SELECT tag, confidence
           FROM image_visual_tags
           WHERE image_content_hash = ?
           ORDER BY confidence DESC`
        )
        .all(single.content_hash) as VisualTagItem[]
    );
  }

  lookups.colsByHash.set(
    single.content_hash,
    db
      .prepare(
        `SELECT col.id, col.name
         FROM collection_images ci
         JOIN collections col ON col.id = ci.collection_id
         WHERE ci.image_content_hash = ?
         ORDER BY col.name ASC`
      )
      .all(single.content_hash) as ImageCollectionItem[]
  );

  const wfRow = db
    .prepare(
      `SELECT
         w.id,
         (w.visual_workflow_json IS NOT NULL AND w.visual_workflow_json != '') AS hasVisual,
         (w.api_workflow_json IS NOT NULL AND w.api_workflow_json != '') AS hasApi
       FROM image_workflows iw
       JOIN workflows w ON w.id = iw.workflow_id
       WHERE iw.image_id = ?
       LIMIT 1`
    )
    .get(single.id) as RawWorkflowPresenceRow | undefined;
  if (wfRow) {
    lookups.wfByImageId.set(single.id, {
      id: wfRow.id,
      hasVisual: Boolean(wfRow.hasVisual),
      hasApi: Boolean(wfRow.hasApi),
    });
  }

  const rrRow = db
    .prepare(
      `SELECT 1
       FROM generation_items gi
       JOIN generation_batches gb ON gb.id = gi.batch_id
       WHERE gi.output_image_id = ? AND gb.theme_title = 'Random Roll'
       LIMIT 1`
    )
    .get(single.id);
  if (rrRow) {
    lookups.randomRollImageIds.add(single.id);
  }

  const singleDrafts = db
    .prepare(
      `SELECT * FROM image_civitai_drafts
       WHERE image_id = ? OR image_content_hash = ?
       ORDER BY id DESC`
    )
    .all(single.id, single.content_hash) as ImageCivitaiDraftRow[];
  if (singleDrafts.length > 0) {
    lookups.civitaiDraftsByImageId.set(single.id, singleDrafts);
  }
}

/** Batched hydration path for gallery pool loads (avoids N+1 queries and large workflow JSON blobs). */
function loadBulkImageLookups(
  lookups: HydrationLookups,
  resolveModel: ReturnType<typeof buildLoraModelResolver>,
  shouldLoadBulkVisualTags: boolean
): void {
  const allLoras = db
    .prepare(
      `SELECT
         id, image_id AS imageId, model_id AS modelId, lora_name AS loraName,
         lora_path AS loraPath, lora_hash AS loraHash,
         model_strength AS modelStrength, clip_strength AS clipStrength,
         node_id AS nodeId, node_type AS nodeType, provenance
       FROM image_loras`
    )
    .all() as RawImageLoraRow[];
  for (const l of allLoras) {
    const enriched = enrichLoraRow(l, resolveModel);
    const arr = lookups.lorasByImageId.get(l.imageId);
    if (arr) arr.push(enriched);
    else lookups.lorasByImageId.set(l.imageId, [enriched]);
  }

  const allChars = db
    .prepare(
      `SELECT
         ic.image_content_hash AS contentHash,
         ic.id, ic.character_id AS characterId, c.name AS characterName,
         ic.status, ic.source, ic.confidence, ic.match_reason AS matchReason,
         ic.appearance_label AS appearanceLabel
       FROM image_characters ic
       JOIN characters c ON c.id = ic.character_id
       WHERE ic.status != 'rejected'
       ORDER BY CASE WHEN ic.status = 'confirmed' THEN 0 ELSE 1 END, c.name ASC`
    )
    .all() as Array<ImageCharacterLink & { contentHash: string }>;
  for (const c of allChars) {
    const { contentHash, ...rest } = c;
    const arr = lookups.charsByHash.get(contentHash);
    if (arr) arr.push(rest);
    else lookups.charsByHash.set(contentHash, [rest]);
  }

  const allTags = db
    .prepare(
      `SELECT it.image_content_hash AS contentHash, t.id, t.name, t.color
       FROM image_tags it
       JOIN tags t ON t.id = it.tag_id
       ORDER BY t.name ASC`
    )
    .all() as Array<ImageTagItem & { contentHash: string }>;
  for (const t of allTags) {
    const { contentHash, ...rest } = t;
    const arr = lookups.tagsByHash.get(contentHash);
    if (arr) arr.push(rest);
    else lookups.tagsByHash.set(contentHash, [rest]);
  }

  const allCols = db
    .prepare(
      `SELECT ci.image_content_hash AS contentHash, col.id, col.name
       FROM collection_images ci
       JOIN collections col ON col.id = ci.collection_id
       ORDER BY col.name ASC`
    )
    .all() as Array<ImageCollectionItem & { contentHash: string }>;
  for (const col of allCols) {
    const { contentHash, ...rest } = col;
    const arr = lookups.colsByHash.get(contentHash);
    if (arr) arr.push(rest);
    else lookups.colsByHash.set(contentHash, [rest]);
  }

  // Fetch workflow presence flags without reading multi-MB workflow JSON blobs
  const allWfs = db
    .prepare(
      `SELECT
         iw.image_id AS imageId,
         w.id,
         (w.visual_workflow_json IS NOT NULL AND w.visual_workflow_json != '') AS hasVisual,
         (w.api_workflow_json IS NOT NULL AND w.api_workflow_json != '') AS hasApi
       FROM image_workflows iw
       JOIN workflows w ON w.id = iw.workflow_id`
    )
    .all() as Array<RawWorkflowPresenceRow & { imageId: number }>;
  for (const w of allWfs) {
    if (!lookups.wfByImageId.has(w.imageId)) {
      lookups.wfByImageId.set(w.imageId, {
        id: w.id,
        hasVisual: Boolean(w.hasVisual),
        hasApi: Boolean(w.hasApi),
      });
    }
  }

  if (shouldLoadBulkVisualTags) {
    const allVTags = db
      .prepare(
        `SELECT image_content_hash AS contentHash, tag, confidence
         FROM image_visual_tags
         ORDER BY confidence DESC`
      )
      .all() as { contentHash: string; tag: string; confidence: number }[];
    for (const vt of allVTags) {
      const arr = lookups.visualTagsByHash.get(vt.contentHash);
      const item = { tag: vt.tag, confidence: vt.confidence };
      if (arr) arr.push(item);
      else lookups.visualTagsByHash.set(vt.contentHash, [item]);
    }
  }

  const allRandomRollRows = db
    .prepare(
      `SELECT DISTINCT gi.output_image_id AS imageId
       FROM generation_items gi
       JOIN generation_batches gb ON gb.id = gi.batch_id
       WHERE gi.output_image_id IS NOT NULL AND gb.theme_title = 'Random Roll'`
    )
    .all() as { imageId: number }[];
  for (const rr of allRandomRollRows) {
    lookups.randomRollImageIds.add(Number(rr.imageId));
  }

  const allCivitaiDrafts = db
    .prepare('SELECT * FROM image_civitai_drafts ORDER BY id DESC')
    .all() as ImageCivitaiDraftRow[];
  for (const d of allCivitaiDrafts) {
    if (d.image_id) {
      const list = lookups.civitaiDraftsByImageId.get(Number(d.image_id));
      if (list) list.push(d);
      else lookups.civitaiDraftsByImageId.set(Number(d.image_id), [d]);
    }
    if (d.image_content_hash) {
      const list = lookups.civitaiDraftsByHash.get(String(d.image_content_hash));
      if (list) list.push(d);
      else lookups.civitaiDraftsByHash.set(String(d.image_content_hash), [d]);
    }
  }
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
