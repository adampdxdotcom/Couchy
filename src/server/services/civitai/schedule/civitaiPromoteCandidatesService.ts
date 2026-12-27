import { db } from '../../../db.ts';
import { appConfig } from '../../../config.ts';
import { inspectCoreImageShare, type CoreShareImageRow } from '../sharing/civitaiShareCore.ts';
import { parseIdsFromCivitaiUrl, type CivitaiDomain } from '../core/civitaiHttpAndParse.ts';
import { buildCivitaiAnalyticsDigest } from '../analytics/civitaiAnalyticsDigestService.ts';
import type {
  CivitaiPromoteCandidateImage,
  CivitaiPromoteModelVersionOption,
  CivitaiPromotePoolResponse,
} from '../../../../shared/civitaiPromoteTypes.ts';

const MAX_CANDIDATES_INSPECTED = 160;
const DAY_NAME_TO_INDEX: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

interface LocalModelMatchRow {
  id: number;
  name: string;
  filename: string;
  model_type: string | null;
  civitai_id: string | null;
  civitai_version_id: string | null;
  civitai_url: string | null;
  download_url: string | null;
}

interface CandidateRawRow extends CoreShareImageRow {
  rating: number;
  created_at: string | null;
  is_shared: number;
}

function getAllowUncharacterizedSetting(): boolean {
  const row = db
    .prepare("SELECT value FROM settings WHERE key = 'civitai_allow_uncharacterized_share'")
    .get() as { value: string } | undefined;
  return row?.value === '1' || row?.value === 'true';
}

function detectDomainFromUrls(civitaiUrl: string | null, downloadUrl: string | null): CivitaiDomain {
  const p1 = parseIdsFromCivitaiUrl(civitaiUrl);
  const p2 = parseIdsFromCivitaiUrl(downloadUrl);
  return p1.domain === 'civitai.red' || p2.domain === 'civitai.red' ? 'civitai.red' : 'civitai.com';
}

/** Finds local `models` rows matching a Civitai version ID or parent model ID. */
function findMatchingLocalModels(params: {
  modelVersionId?: number | null;
  civitaiModelId?: string | null;
}): LocalModelMatchRow[] {
  const verStr =
    params.modelVersionId && Number.isInteger(params.modelVersionId) && params.modelVersionId > 0
      ? String(params.modelVersionId)
      : null;
  const modelStr = params.civitaiModelId ? String(params.civitaiModelId).trim() : null;

  if (verStr && modelStr) {
    return db
      .prepare(
        `SELECT id, name, filename, model_type, civitai_id, civitai_version_id, civitai_url, download_url
         FROM models
         WHERE TRIM(COALESCE(civitai_version_id, '')) = ?
            OR TRIM(COALESCE(civitai_id, '')) = ?`
      )
      .all(verStr, modelStr) as LocalModelMatchRow[];
  }
  if (verStr) {
    return db
      .prepare(
        `SELECT id, name, filename, model_type, civitai_id, civitai_version_id, civitai_url, download_url
         FROM models
         WHERE TRIM(COALESCE(civitai_version_id, '')) = ?`
      )
      .all(verStr) as LocalModelMatchRow[];
  }
  if (modelStr) {
    return db
      .prepare(
        `SELECT id, name, filename, model_type, civitai_id, civitai_version_id, civitai_url, download_url
         FROM models
         WHERE TRIM(COALESCE(civitai_id, '')) = ?`
      )
      .all(modelStr) as LocalModelMatchRow[];
  }
  return [];
}

/** Resolves candidate local image IDs linked to any of the provided local model rows. */
function queryCandidateImageRows(params: {
  localModels: LocalModelMatchRow[];
  minRating: number;
  unsharedOnly: boolean;
  limit: number;
}): CandidateRawRow[] {
  if (params.localModels.length === 0) return [];

  const modelIds = params.localModels.map((m) => m.id);
  const lowerFilenames = Array.from(
    new Set(params.localModels.map((m) => m.filename.trim().toLowerCase()).filter(Boolean))
  );

  // Also include character_loras -> image_characters fallback for character LoRAs
  const idPlaceholders = modelIds.map(() => '?').join(', ');
  const fnPlaceholders = lowerFilenames.map(() => '?').join(', ');

  const matchClauses: string[] = [
    `EXISTS (
       SELECT 1 FROM image_loras il
       WHERE il.image_id = i.id
         AND (il.model_id IN (${idPlaceholders})${
           lowerFilenames.length > 0 ? ` OR LOWER(il.lora_name) IN (${fnPlaceholders})` : ''
         })
     )`,
    `EXISTS (
       SELECT 1 FROM image_models im
       WHERE im.image_id = i.id
         AND (im.model_id IN (${idPlaceholders})${
           lowerFilenames.length > 0 ? ` OR LOWER(im.model_name) IN (${fnPlaceholders})` : ''
         })
     )`,
  ];

  const bindArgs: Array<string | number> = [
    ...modelIds,
    ...lowerFilenames,
    ...modelIds,
    ...lowerFilenames,
  ];

  if (lowerFilenames.length > 0) {
    matchClauses.push(
      `EXISTS (
         SELECT 1 FROM character_loras cl
         JOIN image_characters ic ON ic.character_id = cl.character_id
         WHERE ic.image_content_hash = i.content_hash
           AND ic.status = 'confirmed'
           AND LOWER(cl.lora_name) IN (${fnPlaceholders})
       )`
    );
    bindArgs.push(...lowerFilenames);
  }

  const unsharedClause = params.unsharedOnly
    ? `AND NOT EXISTS (
         SELECT 1 FROM image_civitai_drafts d
         WHERE d.image_id = i.id OR d.image_content_hash = i.content_hash
       )`
    : '';

  const sql = `
    SELECT
      i.id,
      i.content_hash,
      i.relative_path,
      i.filename,
      i.file_size,
      i.width,
      i.height,
      i.format,
      i.is_missing,
      COALESCE(i.is_uploaded_reference, 0) AS is_uploaded_reference,
      COALESCE(i.is_rejected, 0) AS is_rejected,
      i.created_at,
      COALESCE(r.rating, 0) AS rating,
      EXISTS (
        SELECT 1 FROM image_civitai_drafts d
        WHERE d.image_id = i.id OR d.image_content_hash = i.content_hash
      ) AS is_shared
    FROM images i
    LEFT JOIN ratings r ON r.content_hash = i.content_hash
    WHERE i.is_missing = 0
      AND COALESCE(i.is_rejected, 0) = 0
      AND COALESCE(i.is_uploaded_reference, 0) = 0
      AND COALESCE(r.is_archived, 0) = 0
      AND COALESCE(r.rating, 0) >= ?
      AND (${matchClauses.join(' OR ')})
      ${unsharedClause}
    ORDER BY COALESCE(r.rating, 0) DESC, i.created_at DESC, i.id DESC
    LIMIT ?
  `;

  return db
    .prepare(sql)
    .all(params.minRating, ...bindArgs, params.limit) as CandidateRawRow[];
}

/** Fast SQLite count of unshared 4★+ images for a given Civitai model or version ID. */
export function countUnsharedHighRatedForModel(params: {
  civitaiModelId?: string | null;
  modelVersionId?: number | null;
}): number {
  const localModels = findMatchingLocalModels(params);
  if (localModels.length === 0) return 0;
  const rows = queryCandidateImageRows({
    localModels,
    minRating: 4,
    unsharedOnly: true,
    limit: 500,
  });
  return rows.length;
}

/** Lists promotable Civitai model versions known to Couchy (uploaded telemetry + local Civitai-linked models). */
export function listPromotableModelVersions(): CivitaiPromoteModelVersionOption[] {
  const byVersionId = new Map<number, CivitaiPromoteModelVersionOption>();

  const localModels = db
    .prepare(
      `SELECT m.id, m.name, m.filename, m.model_type, m.civitai_id, m.civitai_version_id,
              m.civitai_url, m.download_url,
              (SELECT c.name FROM character_loras cl
               JOIN characters c ON c.id = cl.character_id
               WHERE LOWER(cl.lora_name) = LOWER(m.filename)
               LIMIT 1) AS linked_character_name
       FROM models m
       WHERE m.civitai_version_id IS NOT NULL AND TRIM(m.civitai_version_id) != ''`
    )
    .all() as Array<LocalModelMatchRow & { linked_character_name: string | null }>;

  const localByVerId = new Map<number, LocalModelMatchRow & { linked_character_name: string | null }>();
  const localByModelId = new Map<string, LocalModelMatchRow & { linked_character_name: string | null }>();

  for (const lm of localModels) {
    const parsed = parseIdsFromCivitaiUrl(lm.civitai_url || lm.download_url);
    const verNum = Number(lm.civitai_version_id || parsed.versionId || 0);
    if (Number.isInteger(verNum) && verNum > 0) {
      localByVerId.set(verNum, lm);
    }
    const mid = (lm.civitai_id || parsed.modelId || '').trim();
    if (mid && !localByModelId.has(mid)) {
      localByModelId.set(mid, lm);
    }
  }

  // 1. Uploaded versions captured by Civitai telemetry snapshots (creator's own uploaded models)
  const verSnaps = db
    .prepare(
      `SELECT v.civitai_model_id, v.civitai_version_id, v.version_name, v.base_model,
              MAX(v.captured_at) AS latest_at
       FROM civitai_model_version_metric_snapshots v
       GROUP BY v.civitai_model_id, v.civitai_version_id
       ORDER BY latest_at DESC`
    )
    .all() as Array<{
    civitai_model_id: string;
    civitai_version_id: string;
    version_name: string | null;
    base_model: string | null;
  }>;

  for (const snap of verSnaps) {
    const verNum = Number(snap.civitai_version_id);
    if (!Number.isInteger(verNum) || verNum <= 0 || byVersionId.has(verNum)) continue;
    const local = localByVerId.get(verNum) ?? localByModelId.get(String(snap.civitai_model_id).trim());
    const modelName = local?.name || `Model #${snap.civitai_model_id}`;
    const count = local
      ? queryCandidateImageRows({
          localModels: [local],
          minRating: 4,
          unsharedOnly: true,
          limit: 200,
        }).length
      : 0;

    byVersionId.set(verNum, {
      civitaiModelId: String(snap.civitai_model_id),
      modelVersionId: verNum,
      modelName,
      versionName: snap.version_name || `v${verNum}`,
      baseModel: snap.base_model || null,
      modelType: local?.model_type || 'LORA',
      recommendedDomain: local ? detectDomainFromUrls(local.civitai_url, local.download_url) : 'civitai.com',
      localModelId: local?.id ?? null,
      linkedCharacterName: local?.linked_character_name ?? null,
      unsharedHighRatedCount: count,
    });
  }

  // 2. Include local Civitai-linked models not yet present in version snapshots
  for (const [verNum, local] of localByVerId.entries()) {
    if (byVersionId.has(verNum)) continue;
    const parsed = parseIdsFromCivitaiUrl(local.civitai_url || local.download_url);
    const civitaiModelId = (local.civitai_id || parsed.modelId || String(verNum)).trim();
    const count = queryCandidateImageRows({
      localModels: [local],
      minRating: 4,
      unsharedOnly: true,
      limit: 200,
    }).length;
    byVersionId.set(verNum, {
      civitaiModelId,
      modelVersionId: verNum,
      modelName: local.name || local.filename,
      versionName: `v${verNum}`,
      baseModel: null,
      modelType: local.model_type || 'LORA',
      recommendedDomain: detectDomainFromUrls(local.civitai_url, local.download_url),
      localModelId: local.id,
      linkedCharacterName: local.linked_character_name ?? null,
      unsharedHighRatedCount: count,
    });
  }

  return Array.from(byVersionId.values()).sort(
    (a, b) =>
      b.unsharedHighRatedCount - a.unsharedHighRatedCount ||
      a.modelName.localeCompare(b.modelName)
  );
}

/** Reads upcoming occupied YYYY-MM-DD day keys from scheduled drafts & schedule history. */
function readOccupiedScheduledDayKeys(): string[] {
  const nowIso = new Date().toISOString();
  const keys = new Set<string>();

  const draftRows = db
    .prepare(
      `SELECT DISTINCT scheduled_at FROM image_civitai_drafts
       WHERE scheduled_at IS NOT NULL AND scheduled_at >= ?`
    )
    .all(nowIso) as Array<{ scheduled_at: string }>;
  for (const r of draftRows) {
    const d = new Date(r.scheduled_at);
    if (!Number.isNaN(d.getTime())) {
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      keys.add(`${y}-${m}-${day}`);
    }
  }

  return Array.from(keys).sort();
}

/** Reads Insights peak weekdays (0=Sun..6=Sat) from 30-day post format breakdown. */
function readPeakWeekdays(): { indices: number[]; labels: string[] } {
  try {
    const digest = buildCivitaiAnalyticsDigest({ windowDays: 30 });
    const strong = (digest.formatBreakdown?.byDayOfWeek ?? [])
      .filter((w) => w.postCount >= 2)
      .sort((a, b) => b.avgReactionsPerImage - a.avgReactionsPerImage)
      .slice(0, 2);

    const indices: number[] = [];
    const labels: string[] = [];
    for (const w of strong) {
      const idx = DAY_NAME_TO_INDEX[w.label];
      if (typeof idx === 'number') {
        indices.push(idx);
        labels.push(w.label);
      }
    }
    return { indices, labels };
  } catch {
    return { indices: [], labels: [] };
  }
}

/**
 * Builds the full Promote Model modal payload: model version list, evaluated local candidate
 * thumbnails, Insights peak weekdays, and existing scheduled day keys for collision checks.
 */
export async function getPromoteCandidatePool(params: {
  modelVersionId?: number | null;
  civitaiModelId?: string | null;
  minRating?: number;
  unsharedOnly?: boolean;
}): Promise<CivitaiPromotePoolResponse> {
  const hasCivitaiKey = Boolean(appConfig.civitaiApiKey);
  const allowUncharacterized = getAllowUncharacterizedSetting();
  const minRating = Math.max(0, Math.min(5, Math.round(params.minRating ?? 4)));
  const unsharedOnly = params.unsharedOnly !== false;

  const models = listPromotableModelVersions();

  // Resolve target version (explicit versionId > explicit civitaiModelId > first model with pool)
  let selectedOption: CivitaiPromoteModelVersionOption | null = null;
  if (params.modelVersionId && params.modelVersionId > 0) {
    selectedOption = models.find((m) => m.modelVersionId === params.modelVersionId) ?? null;
  }
  if (!selectedOption && params.civitaiModelId) {
    selectedOption =
      models.find((m) => m.civitaiModelId === String(params.civitaiModelId).trim()) ?? null;
  }
  if (!selectedOption && models.length > 0) {
    selectedOption = models[0];
  }

  const targetVersionId = params.modelVersionId || selectedOption?.modelVersionId || null;
  const targetModelId = params.civitaiModelId || selectedOption?.civitaiModelId || null;

  const localModels = findMatchingLocalModels({
    modelVersionId: targetVersionId,
    civitaiModelId: targetModelId,
  });

  const rawRows = queryCandidateImageRows({
    localModels,
    minRating,
    unsharedOnly,
    limit: MAX_CANDIDATES_INSPECTED,
  });

  const candidates: CivitaiPromoteCandidateImage[] = [];
  let eligibleCount = 0;
  let excludedCount = 0;

  for (const row of rawRows) {
    const evaluation = await inspectCoreImageShare(row, hasCivitaiKey, allowUncharacterized);
    const eligible = evaluation.eligibleForContent && hasCivitaiKey;
    if (eligible) eligibleCount += 1;
    else excludedCount += 1;

    candidates.push({
      imageId: row.id,
      filename: row.filename,
      thumbnailUrl: `/api/images/${row.id}/thumbnail`,
      rating: Number(row.rating || 0),
      isShared: Boolean(row.is_shared),
      width: evaluation.width,
      height: evaluation.height,
      createdAt: row.created_at ?? null,
      eligible,
      exclusionReason: evaluation.exclusionReason ?? (evaluation.reasons[0] || null),
      recommendedDomain: evaluation.recommendedDomain,
      tags: evaluation.prefilledTags,
      linkedCharacterNames: evaluation.linkedCharacters.map((c) => c.name),
    });
  }

  const peak = readPeakWeekdays();
  const occupiedDayKeys = readOccupiedScheduledDayKeys();

  return {
    hasCivitaiKey,
    models,
    selectedModelVersionId: targetVersionId,
    candidates,
    totalMatched: candidates.length,
    eligibleCount,
    excludedCount,
    peakWeekdays: peak.indices,
    peakWeekdayLabels: peak.labels,
    occupiedDayKeys,
  };
}
