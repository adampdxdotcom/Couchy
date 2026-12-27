import { db } from '../../../db.ts';
import { appConfig } from '../../../config.ts';
import { resolveImageDiskPath } from '../../scannerService.ts';
import { getBoolSetting } from '../../settingsService.ts';
import { mapDraftRowToRecord } from '../sync/civitaiDraftStatsMapper.ts';
import { enrichCommentsWithLocalImages } from '../core/civitaiCommentsService.ts';
import {
  classifyPromptGraphMetadata,
  inspectCoreImageShare,
  inspectDiskImageNativeMetadata,
  type CoreShareImageRow,
} from './civitaiShareCore.ts';
import { evaluateCivitaiStackShareEligibility } from './civitaiShareStackEligibility.ts';
import type {
  CivitaiDraftRecord,
  CivitaiShareBatchCheckItem,
  CivitaiShareEligibilityResponse,
} from '../../../../shared/apiTypes.ts';

export { classifyPromptGraphMetadata, inspectDiskImageNativeMetadata };

async function findEligibleSourceInSeries(imageId: number): Promise<number | null> {
  const seriesRows = db
    .prepare(
      `SELECT sib.image_id, i.relative_path, COALESCE(i.is_uploaded_reference, 0) AS is_uploaded_reference
       FROM image_series_items cur
       JOIN image_series_items sib ON sib.series_id = cur.series_id
       JOIN images i ON i.id = sib.image_id
       WHERE cur.image_id = ?
         AND sib.image_id != ?
         AND i.is_missing = 0
         AND COALESCE(i.is_uploaded_reference, 0) = 0
       ORDER BY sib.step_order ASC, sib.image_id ASC`
    )
    .all(imageId, imageId) as Array<{
    image_id: number;
    relative_path: string;
    is_uploaded_reference: number;
  }>;

  for (const row of seriesRows) {
    const diskPath = resolveImageDiskPath(row);
    const inspected = await inspectDiskImageNativeMetadata(diskPath);
    if (inspected.fileExists && inspected.hasNativeMetadata) {
      return row.image_id;
    }
  }
  return null;
}

/**
 * Evaluates full Civitai draft-sharing eligibility, candidate model versions,
 * prefilled form fields, stack eligibility, and prior drafts for a gallery image.
 */
export async function evaluateCivitaiShareEligibility(
  imageId: number,
  options?: { seriesId?: number | null; includeStack?: boolean }
): Promise<CivitaiShareEligibilityResponse> {
  const imageRow = db
    .prepare(
      `SELECT i.id, i.content_hash, i.relative_path, i.filename, i.file_size,
              i.width, i.height, i.format, i.is_missing,
              COALESCE(i.is_uploaded_reference, 0) AS is_uploaded_reference,
              COALESCE(r.is_rejected, 0) AS is_rejected
       FROM images i
       LEFT JOIN ratings r ON r.content_hash = i.content_hash
       WHERE i.id = ?`
    )
    .get(imageId) as CoreShareImageRow | undefined;

  if (!imageRow) {
    throw new Error('Image not found');
  }

  const allowUncharacterizedSetting = getBoolSetting('allow_civitai_share_uncharacterized', false);
  const hasCivitaiKey = Boolean(appConfig.civitaiApiKey && appConfig.civitaiApiKey.trim());

  const core = await inspectCoreImageShare(
    imageRow,
    hasCivitaiKey,
    allowUncharacterizedSetting
  );

  const sourceOriginalImageId =
    core.isStandaloneUpscale || !core.hasNativeMetadata
      ? await findEligibleSourceInSeries(imageId)
      : null;

  const draftRows = db
    .prepare(
      `SELECT *
       FROM image_civitai_drafts
       WHERE image_id = ? OR image_content_hash = ?
       ORDER BY id DESC`
    )
    .all(imageId, imageRow.content_hash) as any[];

  const existingDrafts: CivitaiDraftRecord[] = draftRows.map((row) => {
    const mapped = mapDraftRowToRecord(row);
    return {
      ...mapped,
      comments: enrichCommentsWithLocalImages(mapped.comments),
    };
  });

  const stack =
    options?.includeStack === false
      ? null
      : await evaluateCivitaiStackShareEligibility(imageId, {
          preferredSeriesId: options?.seriesId,
          hasCivitaiKey,
          allowUncharacterizedSetting,
        });

  return {
    eligible: core.eligible,
    hasCivitaiKey,
    reasons: core.reasons,
    hasNativeMetadata: core.hasNativeMetadata,
    isStandaloneUpscale: core.isStandaloneUpscale,
    sourceOriginalImageId,
    fileSizeBytes: core.fileSizeBytes,
    width: core.width,
    height: core.height,
    format: core.format,
    linkedCharacters: core.linkedCharacters,
    allowUncharacterizedSetting,
    prefilledTitle: core.prefilledTitle,
    prefilledDescription: core.prefilledDescription,
    prefilledTags: core.prefilledTags,
    recommendedModelVersionId: core.recommendedModelVersionId,
    recommendedDomain: core.recommendedDomain,
    candidateModelVersions: core.candidateModelVersions,
    embeddedResourceNames: core.embeddedResourceNames,
    existingDrafts,
    stack,
  };
}

const MAX_BATCH_CHECK_IDS = 30;

/**
 * Evaluates Civitai sharing eligibility, prefill metadata, and existing share status
 * for up to 30 gallery image IDs in one call (used by the Custom Set mini-gallery picker).
 */
export async function evaluateCivitaiShareBatch(
  rawIds: number[]
): Promise<CivitaiShareBatchCheckItem[]> {
  const uniqueIds: number[] = [];
  const seen = new Set<number>();
  for (const raw of rawIds) {
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    uniqueIds.push(id);
    if (uniqueIds.length >= MAX_BATCH_CHECK_IDS) break;
  }
  if (uniqueIds.length === 0) return [];

  const allowUncharacterizedSetting = getBoolSetting('allow_civitai_share_uncharacterized', false);
  const hasCivitaiKey = Boolean(appConfig.civitaiApiKey && appConfig.civitaiApiKey.trim());
  const placeholders = uniqueIds.map(() => '?').join(', ');

  const rows = db
    .prepare(
      `SELECT i.id, i.content_hash, i.relative_path, i.filename, i.file_size,
              i.width, i.height, i.format, i.is_missing,
              COALESCE(i.is_uploaded_reference, 0) AS is_uploaded_reference,
              COALESCE(r.is_rejected, 0) AS is_rejected
       FROM images i
       LEFT JOIN ratings r ON r.content_hash = i.content_hash
       WHERE i.id IN (${placeholders})`
    )
    .all(...uniqueIds) as CoreShareImageRow[];

  const rowById = new Map<number, CoreShareImageRow>(rows.map((r) => [r.id, r]));

  // Look up latest Civitai draft/scheduled/published state per image_id or content_hash
  const hashes = Array.from(new Set(rows.map((r) => r.content_hash).filter(Boolean)));
  const statusByImageId = new Map<number, 'published' | 'scheduled' | 'draft'>();
  const statusByHash = new Map<string, 'published' | 'scheduled' | 'draft'>();
  const rankStatus = (s: string) => (s === 'published' ? 3 : s === 'scheduled' ? 2 : 1);

  if (hashes.length > 0) {
    const hashPlaceholders = hashes.map(() => '?').join(', ');
    const draftRows = db
      .prepare(
        `SELECT image_id, image_content_hash, status
         FROM image_civitai_drafts
         WHERE image_id IN (${placeholders}) OR image_content_hash IN (${hashPlaceholders})`
      )
      .all(...uniqueIds, ...hashes) as Array<{
      image_id: number;
      image_content_hash: string;
      status: string;
    }>;

    for (const dr of draftRows) {
      const normalized =
        dr.status === 'published'
          ? 'published'
          : dr.status === 'scheduled'
          ? 'scheduled'
          : 'draft';
      const prevId = statusByImageId.get(dr.image_id);
      if (!prevId || rankStatus(normalized) > rankStatus(prevId)) {
        statusByImageId.set(dr.image_id, normalized);
      }
      const prevHash = statusByHash.get(dr.image_content_hash);
      if (!prevHash || rankStatus(normalized) > rankStatus(prevHash)) {
        statusByHash.set(dr.image_content_hash, normalized);
      }
    }
  }

  const results: CivitaiShareBatchCheckItem[] = [];
  for (const id of uniqueIds) {
    const row = rowById.get(id);
    if (!row) continue;
    const core = await inspectCoreImageShare(row, hasCivitaiKey, allowUncharacterizedSetting);
    results.push({
      imageId: row.id,
      filename: row.filename,
      thumbnailUrl: `/api/images/${row.id}/thumbnail`,
      width: core.width,
      height: core.height,
      eligible: core.eligible,
      reason: core.eligible ? null : core.reasons[0] || core.exclusionReason || 'Not eligible',
      prefilledTitle: core.prefilledTitle,
      prefilledDescription: core.prefilledDescription,
      tags: core.prefilledTags,
      recommendedModelVersionId: core.recommendedModelVersionId,
      recommendedDomain: core.recommendedDomain,
      candidateModelVersions: core.candidateModelVersions,
      embeddedResourceNames: core.embeddedResourceNames,
      existingPostStatus:
        statusByImageId.get(row.id) ?? statusByHash.get(row.content_hash) ?? null,
    });
  }

  return results;
}
