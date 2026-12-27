import { db } from '../../db.ts';
import { parsePreviewImagesJson } from '../civitai/core/civitaiHttpAndParse.ts';
import {
  parseCivitaiCommentsJson,
  parseCivitaiStatsJson,
} from '../civitai/models/civitaiModelStatsHelper.ts';
import { getOrBuildStampedCatalog } from '../stampedCatalogCache.ts';
import type { LoraCategory, ModelInventoryItem, ModelType } from '../../../shared/types.ts';

interface InstalledModelRow {
  id: number;
  name: string;
  filename: string;
  model_type: ModelType;
  lora_category: string | null;
  file_path: string | null;
  file_size: number | null;
  sha256_hash: string | null;
  autov2_hash: string | null;
  is_installed: number;
  comfyui_path: string | null;
  download_file_path: string | null;
  is_hidden: number | null;
  source_type: ModelInventoryItem['sourceType'];
  download_url: string | null;
  civitai_id: string | null;
  civitai_version_id: string | null;
  civitai_url: string | null;
  base_model: string | null;
  recommended_weight: number | null;
  civitai_description?: string | null;
  preview_images_json: string | null;
  civitai_fetched_at: string | null;
  hf_repo_id: string | null;
  user_notes: string | null;
  nickname: string | null;
  mention_enabled: number | null;
  llm_description: string | null;
  last_seen_at: string;
  civitai_creator_username: string | null;
  is_own_civitai_upload: number | null;
  civitai_stats_json?: string | null;
  civitai_comments_json?: string | null;
  civitai_stats_synced_at: string | null;
  dependentImageCount?: number | null;
  dependentWorkflowCount?: number | null;
  avgRating?: number | null;
}

function mapModelInventoryRow(r: InstalledModelRow, compact: boolean): ModelInventoryItem {
  const isInstalled = Boolean(r.is_installed);
  const downloadFilePath = r.download_file_path || null;
  const parsedPreviews = parsePreviewImagesJson(r.preview_images_json, r.id);

  return {
    id: r.id,
    name: r.name,
    filename: r.filename,
    modelType: r.model_type,
    loraCategory: (r.lora_category || 'unclassified') as LoraCategory,
    filePath: r.file_path || null,
    fileSize: r.file_size ?? null,
    sha256Hash: r.sha256_hash || null,
    autov2Hash: r.autov2_hash || null,
    isInstalled,
    isDownloadedPendingImport: Boolean(!isInstalled && downloadFilePath),
    comfyuiPath: r.comfyui_path || null,
    downloadFilePath,
    isHidden: Boolean(r.is_hidden),
    sourceType: r.source_type,
    downloadUrl: r.download_url || null,
    civitaiId: r.civitai_id || null,
    civitaiVersionId: r.civitai_version_id || null,
    civitaiUrl: r.civitai_url || null,
    baseModel: r.base_model || null,
    recommendedWeight:
      r.recommended_weight !== null && r.recommended_weight !== undefined
        ? Number(r.recommended_weight)
        : null,
    civitaiDescription: compact ? null : r.civitai_description || null,
    previewImages: compact ? parsedPreviews.slice(0, 1) : parsedPreviews,
    civitaiFetchedAt: r.civitai_fetched_at || null,
    hfRepoId: r.hf_repo_id || null,
    userNotes: r.user_notes || null,
    nickname: r.nickname || null,
    mentionEnabled: Boolean(r.mention_enabled),
    llmDescription: r.llm_description || null,
    averageRating: compact ? 0 : Number(r.avgRating ? Number(r.avgRating).toFixed(2) : 0),
    lastSeenAt: r.last_seen_at,
    dependentImageCount: compact ? 0 : Number(r.dependentImageCount || 0),
    dependentWorkflowCount: compact ? 0 : Number(r.dependentWorkflowCount || 0),
    civitaiCreatorUsername: r.civitai_creator_username || null,
    isOwnCivitaiUpload: Boolean(r.is_own_civitai_upload),
    civitaiStats: compact ? null : parseCivitaiStatsJson(r.civitai_stats_json),
    civitaiComments: compact ? [] : parseCivitaiCommentsJson(r.civitai_comments_json),
    civitaiStatsSyncedAt: r.civitai_stats_synced_at || null,
  };
}

/**
 * Lists model inventory. When `compact` is true, runs a zero-join query directly against `models`
 * and omits heavy Civitai HTML descriptions, stats, and comment arrays (keeping at most 1 cover
 * preview URL for Quick Gen @mention avatars).
 */
export function listModelInventory(options?: { compact?: boolean }): ModelInventoryItem[] {
  const compact = Boolean(options?.compact);
  return getOrBuildStampedCatalog(compact ? 'models:compact' : 'models:full', () => {
    if (compact) {
      const rows = db
        .prepare(
          `
          SELECT
            id, name, filename, model_type, lora_category, file_path, file_size,
            sha256_hash, autov2_hash, is_installed, comfyui_path, download_file_path,
            is_hidden, source_type, download_url, civitai_id, civitai_version_id,
            civitai_url, base_model, recommended_weight, preview_images_json,
            civitai_fetched_at, hf_repo_id, user_notes, nickname, mention_enabled,
            llm_description, last_seen_at, civitai_creator_username,
            is_own_civitai_upload, civitai_stats_synced_at
          FROM models
          ORDER BY is_installed DESC, filename COLLATE NOCASE ASC
        `
        )
        .all() as InstalledModelRow[];

      return rows.map((r) => mapModelInventoryRow(r, true));
    }

    const rows = db
      .prepare(
        `
        SELECT
          m.*,
          COUNT(DISTINCT i.id) AS dependentImageCount,
          COUNT(DISTINCT iw.workflow_id) AS dependentWorkflowCount,
          AVG(CASE WHEN rt.rating > 0 THEN rt.rating ELSE NULL END) AS avgRating
        FROM models m
        LEFT JOIN image_models im ON LOWER(im.model_name) = LOWER(m.filename)
        LEFT JOIN images i ON i.id = im.image_id AND i.is_missing = 0
        LEFT JOIN ratings rt ON rt.content_hash = i.content_hash
        LEFT JOIN image_workflows iw ON iw.image_id = i.id
        GROUP BY m.id
        ORDER BY m.is_installed DESC, dependentImageCount DESC, m.filename COLLATE NOCASE ASC
      `
      )
      .all() as InstalledModelRow[];

    return rows.map((r) => mapModelInventoryRow(r, false));
  });
}
