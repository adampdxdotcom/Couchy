import { db } from '../../db.ts';
import { parsePreviewImagesJson } from '../civitai/core/civitaiHttpAndParse.ts';
import {
  parseCivitaiCommentsJson,
  parseCivitaiStatsJson,
} from '../civitai/models/civitaiModelStatsHelper.ts';
import { getCharacterPortraitMetadataMap } from '../characterService.ts';
import { getOrBuildStampedCatalog } from '../stampedCatalogCache.ts';
import {
  detectLoraRedownloadProvider,
  loadLatestLoraDownloadJobMap,
  resolveDeletableLoraDownloadPath,
  resolveReadOnlyComfyLoraPath,
} from '../loraDownloadFileService.ts';
import type { LoraExplorerItem } from '../../../shared/types.ts';

/** Lightweight LoRA list omitting Civitai blobs and multi-table joins for fast startup. */
function loadCompactLoraExplorerItems(): LoraExplorerItem[] {
  const countRows = db
    .prepare(
      `SELECT LOWER(il.lora_name) AS lowerName, COUNT(DISTINCT il.image_id) AS imageCount
       FROM image_loras il
       JOIN images i ON i.id = il.image_id AND i.is_missing = 0
       GROUP BY LOWER(il.lora_name)`
    )
    .all() as { lowerName: string; imageCount: number }[];
  const countByLower = new Map<string, number>();
  for (const c of countRows) {
    countByLower.set(c.lowerName, Number(c.imageCount || 0));
  }

  const compactRows = db
    .prepare(
      `SELECT
         m.id AS modelId,
         m.filename,
         COALESCE(m.name, REPLACE(m.filename, '.safetensors', '')) AS name,
         m.file_path AS filePath,
         m.file_size AS fileSize,
         m.sha256_hash AS sha256Hash,
         m.autov2_hash AS autov2Hash,
         COALESCE(m.lora_category, 'unclassified') AS loraCategory,
         COALESCE(m.is_installed, 0) AS isInstalled,
         m.comfyui_path AS comfyuiPath,
         m.download_file_path AS downloadFilePath,
         COALESCE(m.is_hidden, 0) AS isHidden,
         m.download_url AS downloadUrl,
         m.civitai_id AS civitaiId,
         m.civitai_version_id AS civitaiVersionId,
         m.civitai_url AS civitaiUrl,
         m.base_model AS baseModel,
         m.recommended_weight AS recommendedWeight,
         m.civitai_fetched_at AS civitaiFetchedAt,
         m.hf_repo_id AS hfRepoId,
         m.user_notes AS userNotes,
         m.nickname AS nickname,
         COALESCE(m.mention_enabled, 0) AS mentionEnabled,
         COALESCE(m.default_model_strength, 1.0) AS defaultModelStrength,
         COALESCE(m.default_clip_strength, 1.0) AS defaultClipStrength,
         m.trigger_word AS triggerWord,
         m.llm_description AS llmDescription,
         m.civitai_creator_username AS civitaiCreatorUsername,
         COALESCE(m.is_own_civitai_upload, 0) AS isOwnCivitaiUpload,
         m.civitai_stats_synced_at AS civitaiStatsSyncedAt
       FROM models m
       WHERE m.model_type = 'lora'
       GROUP BY LOWER(m.filename)`
    )
    .all() as any[];

  const latestJobMap = loadLatestLoraDownloadJobMap();

  return compactRows
    .map((r) => {
      const lower = String(r.filename || '').toLowerCase();
      const canDeleteDownloadedFile = Boolean(
        resolveDeletableLoraDownloadPath({
          filename: r.filename,
          filePath: r.filePath ?? null,
          downloadFilePath: r.downloadFilePath ?? null,
        })
      );
      const hasReadOnlyComfyCopy = Boolean(
        canDeleteDownloadedFile &&
          resolveReadOnlyComfyLoraPath({
            filename: r.filename,
            filePath: r.filePath ?? null,
          })
      );
      const redownloadProvider = detectLoraRedownloadProvider(
        {
          filename: r.filename,
          downloadUrl: r.downloadUrl ?? null,
          civitaiId: r.civitaiId ?? null,
          civitaiVersionId: r.civitaiVersionId ?? null,
          civitaiUrl: r.civitaiUrl ?? null,
          hfRepoId: r.hfRepoId ?? null,
        },
        latestJobMap.get(lower)
      );
      return {
        name: r.name,
        modelId: r.modelId ?? null,
        filename: r.filename,
        filePath: r.filePath ?? null,
        fileSize: r.fileSize ?? null,
        sha256Hash: r.sha256Hash ?? null,
        autov2Hash: r.autov2Hash ?? null,
        loraCategory: r.loraCategory || 'unclassified',
        isInstalled: Boolean(r.isInstalled),
        isDownloadedPendingImport: Boolean(!r.isInstalled && r.downloadFilePath),
        comfyuiPath: r.comfyuiPath ?? null,
        downloadFilePath: r.downloadFilePath ?? null,
        isHidden: Boolean(r.isHidden),
        downloadUrl: r.downloadUrl ?? null,
        civitaiId: r.civitaiId ?? null,
        civitaiVersionId: r.civitaiVersionId ?? null,
        civitaiUrl: r.civitaiUrl ?? null,
        baseModel: r.baseModel ?? null,
        recommendedWeight:
          r.recommendedWeight !== null && r.recommendedWeight !== undefined
            ? Number(r.recommendedWeight)
            : null,
        civitaiDescription: null,
        previewImages: [],
        civitaiFetchedAt: r.civitaiFetchedAt ?? null,
        hfRepoId: r.hfRepoId ?? null,
        userNotes: r.userNotes ?? null,
        nickname: r.nickname || null,
        mentionEnabled: Boolean(r.mentionEnabled),
        defaultModelStrength: Number(r.defaultModelStrength ?? 1.0),
        defaultClipStrength: Number(r.defaultClipStrength ?? 1.0),
        triggerWord: r.triggerWord || null,
        llmDescription: r.llmDescription || null,
        civitaiCreatorUsername: r.civitaiCreatorUsername || null,
        isOwnCivitaiUpload: Boolean(r.isOwnCivitaiUpload),
        civitaiStats: null,
        civitaiComments: [],
        civitaiStatsSyncedAt: r.civitaiStatsSyncedAt || null,
        imageCount: countByLower.get(lower) ?? 0,
        workflowCount: 0,
        averageRating: 0,
        minModelStrength: null,
        maxModelStrength: null,
        avgModelStrength: null,
        minClipStrength: null,
        maxClipStrength: null,
        characters: [],
        canDeleteDownloadedFile,
        hasReadOnlyComfyCopy,
        redownloadProvider,
      };
    })
    .sort(
      (a, b) =>
        b.imageCount - a.imageCount ||
        a.filename.localeCompare(b.filename, undefined, { sensitivity: 'base' })
    );
}

/** Full LoRA Explorer catalog including usage stats, Civitai metadata, and linked characters. */
function loadFullLoraExplorerItems(): LoraExplorerItem[] {
  const rows = db
    .prepare(
      `
      SELECT
        COALESCE(m.filename, il.lora_name) AS filename,
        COALESCE(m.name, REPLACE(il.lora_name, '.safetensors', '')) AS name,
        m.id AS modelId,
        m.file_path AS filePath,
        m.file_size AS fileSize,
        m.sha256_hash AS sha256Hash,
        m.autov2_hash AS autov2Hash,
        COALESCE(m.lora_category, 'unclassified') AS loraCategory,
        COALESCE(m.is_installed, 0) AS isInstalled,
        m.comfyui_path AS comfyuiPath,
        m.download_file_path AS downloadFilePath,
        COALESCE(m.is_hidden, 0) AS isHidden,
        m.download_url AS downloadUrl,
        m.civitai_id AS civitaiId,
        m.civitai_version_id AS civitaiVersionId,
        m.civitai_url AS civitaiUrl,
        m.base_model AS baseModel,
        m.recommended_weight AS recommendedWeight,
        m.civitai_description AS civitaiDescription,
        m.preview_images_json AS previewImagesJson,
        m.civitai_fetched_at AS civitaiFetchedAt,
        m.hf_repo_id AS hfRepoId,
        m.user_notes AS userNotes,
        m.nickname AS nickname,
        COALESCE(m.mention_enabled, 0) AS mentionEnabled,
        COALESCE(m.default_model_strength, 1.0) AS defaultModelStrength,
        COALESCE(m.default_clip_strength, 1.0) AS defaultClipStrength,
        m.trigger_word AS triggerWord,
        m.llm_description AS llmDescription,
        m.civitai_creator_username AS civitaiCreatorUsername,
        COALESCE(m.is_own_civitai_upload, 0) AS isOwnCivitaiUpload,
        m.civitai_stats_json AS civitaiStatsJson,
        m.civitai_comments_json AS civitaiCommentsJson,
        m.civitai_stats_synced_at AS civitaiStatsSyncedAt,
        COUNT(DISTINCT il.image_id) AS imageCount,
        COUNT(DISTINCT iw.workflow_id) AS workflowCount,
        AVG(CASE WHEN r.rating > 0 THEN r.rating ELSE NULL END) AS avgRating,
        MIN(il.model_strength) AS minModelStrength,
        MAX(il.model_strength) AS maxModelStrength,
        AVG(il.model_strength) AS avgModelStrength,
        MIN(il.clip_strength) AS minClipStrength,
        MAX(il.clip_strength) AS maxClipStrength
      FROM models m
      LEFT JOIN image_loras il ON LOWER(il.lora_name) = LOWER(m.filename)
      LEFT JOIN images i ON i.id = il.image_id AND i.is_missing = 0
      LEFT JOIN ratings r ON r.content_hash = i.content_hash
      LEFT JOIN image_workflows iw ON iw.image_id = i.id
      WHERE m.model_type = 'lora'
      GROUP BY LOWER(m.filename)
      ORDER BY imageCount DESC, m.filename COLLATE NOCASE ASC
    `
    )
    .all() as any[];

  const portraitMap = getCharacterPortraitMetadataMap();

  // Bulk-fetch all LoRA-to-character links in one query instead of N+1 per LoRA row
  const allLinkedCharRows = db
    .prepare(
      `SELECT LOWER(cl.lora_name) AS lowerLoraName, c.id, c.name, cl.appearance_label AS appearanceLabel
       FROM character_loras cl
       JOIN characters c ON c.id = cl.character_id`
    )
    .all() as { lowerLoraName: string; id: number; name: string; appearanceLabel: string }[];

  const charsByLowerLora = new Map<string, LoraExplorerItem['characters']>();
  for (const c of allLinkedCharRows) {
    const portraitInfo = portraitMap.get(c.id);
    const entry = {
      id: c.id,
      name: c.name,
      appearanceLabel: c.appearanceLabel,
      portraitThumbnailUrl: portraitInfo?.url ?? null,
      portraitCrop: portraitInfo?.crop ?? null,
    };
    const arr = charsByLowerLora.get(c.lowerLoraName);
    if (arr) arr.push(entry);
    else charsByLowerLora.set(c.lowerLoraName, [entry]);
  }

  const latestJobMap = loadLatestLoraDownloadJobMap();

  return rows.map((r) => {
    const lower = String(r.filename || '').toLowerCase();
    const linkedChars = charsByLowerLora.get(lower) || [];
    const canDeleteDownloadedFile = Boolean(
      resolveDeletableLoraDownloadPath({
        filename: r.filename,
        filePath: r.filePath ?? null,
        downloadFilePath: r.downloadFilePath ?? null,
      })
    );
    const hasReadOnlyComfyCopy = Boolean(
      canDeleteDownloadedFile &&
        resolveReadOnlyComfyLoraPath({
          filename: r.filename,
          filePath: r.filePath ?? null,
        })
    );
    const redownloadProvider = detectLoraRedownloadProvider(
      {
        filename: r.filename,
        downloadUrl: r.downloadUrl ?? null,
        civitaiId: r.civitaiId ?? null,
        civitaiVersionId: r.civitaiVersionId ?? null,
        civitaiUrl: r.civitaiUrl ?? null,
        hfRepoId: r.hfRepoId ?? null,
      },
      latestJobMap.get(lower)
    );

    return {
      name: r.name,
      modelId: r.modelId ?? null,
      filename: r.filename,
      filePath: r.filePath ?? null,
      fileSize: r.fileSize ?? null,
      sha256Hash: r.sha256Hash ?? null,
      autov2Hash: r.autov2Hash ?? null,
      loraCategory: r.loraCategory || 'unclassified',
      isInstalled: Boolean(r.isInstalled),
      isDownloadedPendingImport: Boolean(!r.isInstalled && r.downloadFilePath),
      comfyuiPath: r.comfyuiPath ?? null,
      downloadFilePath: r.downloadFilePath ?? null,
      isHidden: Boolean(r.isHidden),
      downloadUrl: r.downloadUrl ?? null,
      civitaiId: r.civitaiId ?? null,
      civitaiVersionId: r.civitaiVersionId ?? null,
      civitaiUrl: r.civitaiUrl ?? null,
      baseModel: r.baseModel ?? null,
      recommendedWeight:
        r.recommendedWeight !== null && r.recommendedWeight !== undefined
          ? Number(r.recommendedWeight)
          : null,
      civitaiDescription: r.civitaiDescription ?? null,
      previewImages: parsePreviewImagesJson(r.previewImagesJson, r.modelId),
      civitaiFetchedAt: r.civitaiFetchedAt ?? null,
      hfRepoId: r.hfRepoId ?? null,
      userNotes: r.userNotes ?? null,
      nickname: r.nickname || null,
      mentionEnabled: Boolean(r.mentionEnabled),
      defaultModelStrength: Number(r.defaultModelStrength ?? 1.0),
      defaultClipStrength: Number(r.defaultClipStrength ?? 1.0),
      triggerWord: r.triggerWord || null,
      llmDescription: r.llmDescription || null,
      civitaiCreatorUsername: r.civitaiCreatorUsername || null,
      isOwnCivitaiUpload: Boolean(r.isOwnCivitaiUpload),
      civitaiStats: parseCivitaiStatsJson(r.civitaiStatsJson),
      civitaiComments: parseCivitaiCommentsJson(r.civitaiCommentsJson),
      civitaiStatsSyncedAt: r.civitaiStatsSyncedAt || null,
      imageCount: Number(r.imageCount || 0),
      workflowCount: Number(r.workflowCount || 0),
      averageRating: Number(r.avgRating ? Number(r.avgRating).toFixed(2) : 0),
      minModelStrength:
        r.minModelStrength !== null ? Number(Number(r.minModelStrength).toFixed(2)) : null,
      maxModelStrength:
        r.maxModelStrength !== null ? Number(Number(r.maxModelStrength).toFixed(2)) : null,
      avgModelStrength:
        r.avgModelStrength !== null ? Number(Number(r.avgModelStrength).toFixed(2)) : null,
      minClipStrength:
        r.minClipStrength !== null ? Number(Number(r.minClipStrength).toFixed(2)) : null,
      maxClipStrength:
        r.maxClipStrength !== null ? Number(Number(r.maxClipStrength).toFixed(2)) : null,
      characters: linkedChars,
      canDeleteDownloadedFile,
      hasReadOnlyComfyCopy,
      redownloadProvider,
    };
  });
}

/**
 * Aggregates LoRA Explorer records combining installed models and extracted image_loras.
 * Uses the stamped catalog cache for both compact (startup) and full (explorer) modes.
 */
export function listLoraExplorerItems(options?: { compact?: boolean }): LoraExplorerItem[] {
  const compact = Boolean(options?.compact);
  return getOrBuildStampedCatalog(compact ? 'loras:compact' : 'loras:full', () =>
    compact ? loadCompactLoraExplorerItems() : loadFullLoraExplorerItems()
  );
}
