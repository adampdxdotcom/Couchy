import fs from 'fs';
import crypto from 'crypto';
import { db } from '../../../db.ts';
import type { CivitaiNormalizedMeta } from '../core/civitaiHttpAndParse.ts';
import {
  autoEnableCivitaiShareForModel,
  type CivitaiModelLifecycleStatus,
} from '../sharing/civitaiAutoShareService.ts';
import { invalidateInstalledModelsCache } from './civitaiInstalledModelMatcher.ts';
import type { StoredPreviewImageEntry } from './civitaiModelPreviewCache.ts';
import type { CivitaiModelStatsSummary } from '../../../../shared/apiTypes.ts';

/**
 * Propagates newly resolved model ID and trigger word onto linked `character_loras` rows without
 * overwriting user-customized character trigger words.
 */
export function propagateModelLinkToCharacters(
  modelId: number,
  filename: string,
  triggerWord: string | null
): void {
  const cleanTrigger = triggerWord?.trim() || '';
  db.prepare(
    `UPDATE character_loras
     SET model_id = COALESCE(model_id, ?),
         trigger_word = CASE
           WHEN TRIM(COALESCE(trigger_word, '')) = '' AND ? != '' THEN ?
           ELSE trigger_word
         END
     WHERE LOWER(lora_name) = LOWER(?)`
  ).run(modelId, cleanTrigger, cleanTrigger, filename);
}

/**
 * Applies Civitai enrichment metadata onto an existing `models` row.
 * Follows the non-destructive conflict policy: only fills `trigger_word` when empty
 * and `default_model_strength` when still at the `1.0` default.
 */
export function applyCivitaiEnrichmentToModel(
  modelId: number,
  meta: CivitaiNormalizedMeta,
  cachedPreviews: StoredPreviewImageEntry[],
  extraMeta?: {
    hfRepoId?: string | null;
    downloadUrl?: string | null;
    creatorUsername?: string | null;
    isOwnUpload?: boolean;
    stats?: CivitaiModelStatsSummary | null;
    overwriteCivitaiLink?: boolean;
    civitaiModelStatus?: CivitaiModelLifecycleStatus | null;
  }
): { filledTriggerWord: boolean; filledDefaultStrength: boolean } {
  const existing = db
    .prepare(
      `SELECT id, filename, trigger_word, default_model_strength, civitai_id, civitai_version_id,
              civitai_url, civitai_model_status, base_model, recommended_weight, civitai_description, preview_images_json
       FROM models WHERE id = ?`
    )
    .get(modelId) as any;

  if (!existing) {
    throw new Error('Model record not found');
  }

  let nextTriggerWord = existing.trigger_word || null;
  let filledTriggerWord = false;
  const joinedWords = meta.trainedWords.join(', ');
  if ((!nextTriggerWord || !String(nextTriggerWord).trim()) && joinedWords) {
    nextTriggerWord = joinedWords;
    filledTriggerWord = true;
  }

  let nextModelStrength =
    existing.default_model_strength !== null && existing.default_model_strength !== undefined
      ? Number(existing.default_model_strength)
      : 1.0;
  let filledDefaultStrength = false;
  if (
    Math.abs(nextModelStrength - 1.0) < 0.001 &&
    meta.recommendedWeight !== null &&
    meta.recommendedWeight !== undefined
  ) {
    nextModelStrength = Math.max(-10.0, Math.min(10.0, Number(meta.recommendedWeight)));
    filledDefaultStrength = true;
  }

  const nextPreviewsJson =
    cachedPreviews.length > 0
      ? JSON.stringify(cachedPreviews)
      : existing.preview_images_json || '[]';

  const statsJson = extraMeta?.stats ? JSON.stringify(extraMeta.stats) : null;
  const overwrite = extraMeta?.overwriteCivitaiLink ? 1 : 0;
  const wasUnlinked = !existing.civitai_id && !existing.civitai_version_id && !existing.civitai_url;
  const prevStatus = String(existing.civitai_model_status || '').trim().toLowerCase();
  const nextCivitaiStatus = extraMeta?.civitaiModelStatus ?? null;

  db.prepare(
    `UPDATE models
     SET civitai_id = CASE WHEN ? = 1 AND ? IS NOT NULL THEN ? ELSE COALESCE(?, civitai_id) END,
         civitai_version_id = CASE WHEN ? = 1 AND ? IS NOT NULL THEN ? ELSE COALESCE(?, civitai_version_id) END,
         civitai_url = CASE WHEN ? = 1 AND ? IS NOT NULL THEN ? ELSE COALESCE(?, civitai_url) END,
         civitai_model_status = COALESCE(?, civitai_model_status),
         hf_repo_id = COALESCE(?, hf_repo_id),
         download_url = COALESCE(download_url, ?),
         base_model = CASE WHEN ? = 1 AND ? IS NOT NULL THEN ? ELSE COALESCE(?, base_model) END,
         recommended_weight = COALESCE(?, recommended_weight),
         civitai_description = CASE WHEN ? = 1 AND ? IS NOT NULL THEN ? ELSE COALESCE(?, civitai_description) END,
         preview_images_json = ?,
         trigger_word = ?,
         default_model_strength = ?,
         civitai_creator_username = COALESCE(?, civitai_creator_username),
         is_own_civitai_upload = CASE WHEN ? = 1 THEN 1 ELSE is_own_civitai_upload END,
         civitai_stats_json = COALESCE(?, civitai_stats_json),
         civitai_stats_synced_at = CASE WHEN ? IS NOT NULL THEN datetime('now') ELSE civitai_stats_synced_at END,
         civitai_fetched_at = datetime('now')
     WHERE id = ?`
  ).run(
    overwrite,
    meta.civitaiId,
    meta.civitaiId,
    meta.civitaiId,
    overwrite,
    meta.civitaiVersionId,
    meta.civitaiVersionId,
    meta.civitaiVersionId,
    overwrite,
    meta.civitaiUrl,
    meta.civitaiUrl,
    meta.civitaiUrl,
    nextCivitaiStatus,
    extraMeta?.hfRepoId || null,
    extraMeta?.downloadUrl || null,
    overwrite,
    meta.baseModel,
    meta.baseModel,
    meta.baseModel,
    meta.recommendedWeight,
    overwrite,
    meta.civitaiDescription,
    meta.civitaiDescription,
    meta.civitaiDescription,
    nextPreviewsJson,
    nextTriggerWord,
    nextModelStrength,
    extraMeta?.creatorUsername || null,
    extraMeta?.isOwnUpload ? 1 : 0,
    statsJson,
    statsJson,
    modelId
  );

  propagateModelLinkToCharacters(modelId, existing.filename, nextTriggerWord);

  // Auto-enable character sharing when a LoRA newly links to a live Civitai model or goes live from Draft/Scheduled
  const becameLive =
    nextCivitaiStatus === 'Published' &&
    (wasUnlinked || prevStatus === 'draft' || prevStatus === 'scheduled');
  if (becameLive) {
    autoEnableCivitaiShareForModel({
      modelId,
      civitaiModelId: meta.civitaiId,
      civitaiVersionId: meta.civitaiVersionId,
      filename: existing.filename,
      reason: wasUnlinked ? 'civitai-newly-linked' : 'civitai-went-live',
    });
  }

  invalidateInstalledModelsCache();
  return { filledTriggerWord, filledDefaultStrength };
}

/**
 * Streams a local model file on disk to compute SHA-256 and AutoV2 hashes without loading into RAM.
 */
export function computeFileSha256Stream(filePath: string): Promise<{ sha256: string; autov2: string }> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', (err) => reject(err));
    stream.on('end', () => {
      const hex = hash.digest('hex').toLowerCase();
      resolve({ sha256: hex, autov2: hex.slice(0, 10) });
    });
  });
}
