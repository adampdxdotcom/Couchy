import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { db } from '../db.ts';
import { appConfig } from '../config.ts';
import { logger } from '../logger.ts';
import {
  MODEL_DIR_TYPE_MAP,
  MODEL_EXTS,
  pathExistsAsync,
  walkDirectoryFilesAsync,
} from './fsWalkService.ts';
import { recomputeImageDependencyStatus } from './scannerService.ts';
import { parsePreviewImagesJson } from './civitai/civitaiHttpAndParse.ts';
import {
  parseCivitaiCommentsJson,
  parseCivitaiStatsJson,
} from './civitai/civitaiModelStatsHelper.ts';
import { invalidateInstalledModelsCache } from './civitai/civitaiModelEnrichmentService.ts';
import { invalidateStorageUsageStatsCache } from './storageStatsService.ts';
import { notifyWorkspaceDataChanged } from './liveMonitor/liveMonitorState.ts';
import { getOrBuildStampedCatalog } from './stampedCatalogCache.ts';
import type { LoraCategory, ModelInventoryItem, ModelType } from '../../shared/types.ts';

interface ExistingModelLookupRow {
  id: number;
  filename: string;
  file_path: string | null;
  file_size: number | null;
  sha256_hash: string | null;
  autov2_hash: string | null;
  is_installed: number;
  comfyui_path: string | null;
  download_file_path: string | null;
}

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

export interface LoraMentionConfigInput {
  loraName: string;
  name?: unknown;
  mentionEnabled?: unknown;
  nickname?: unknown;
  defaultModelStrength?: unknown;
  defaultClipStrength?: unknown;
  triggerWord?: unknown;
  llmDescription?: unknown;
}

/**
 * Extracts selectable options from ComfyUI /object_info for both V1 array inputs
 * (`[["a.pth"], {}]`) and V3 COMBO inputs (`["COMBO", { options: ["a.pth"] }]`).
 */
export function extractComfyObjectInfoChoices(
  objectInfo: Record<string, any> | null,
  nodeClass: string,
  inputField: string
): string[] {
  const nodeDef = objectInfo?.[nodeClass];
  const fieldDef = nodeDef?.input?.required?.[inputField] ?? nodeDef?.input?.optional?.[inputField];
  if (!Array.isArray(fieldDef)) return [];

  let rawOptions: unknown[] | null = null;
  if (Array.isArray(fieldDef[0])) {
    rawOptions = fieldDef[0];
  } else if (fieldDef[0] === 'COMBO' && Array.isArray(fieldDef[1]?.options)) {
    rawOptions = fieldDef[1].options;
  }

  if (!rawOptions) return [];
  return rawOptions
    .map((v) => String(v ?? '').trim())
    .filter((v) => Boolean(v) && v !== 'None');
}

/**
 * Computes SHA-256 and AutoV2 (first 10 chars) for smaller model files (<= 350MB) asynchronously.
 */
async function computeModelHashesIfFeasible(
  filePath: string,
  size: number
): Promise<{
  sha256: string | null;
  autov2: string | null;
}> {
  if (size > 350 * 1024 * 1024) {
    return { sha256: null, autov2: null };
  }
  try {
    const data = await fs.promises.readFile(filePath);
    const hex = crypto.createHash('sha256').update(data).digest('hex');
    return { sha256: hex, autov2: hex.slice(0, 10) };
  } catch {
    return { sha256: null, autov2: null };
  }
}

let inFlightModelSync: Promise<ModelInventoryItem[]> | null = null;
let queuedModelSync = false;
let hasCompletedInitialDependencySync = false;

/**
 * Inventories models across COMFYUI_MODELS_DIR, ComfyUI /object_info, and DOWNLOADS_DIR.
 * Concurrent calls are coalesced so rapid watcher/reconnect triggers never overlap or drop
 * a trailing change. Only models verified inside COMFYUI_MODELS_DIR (complete copy) or
 * ComfyUI /object_info are marked `is_installed = 1`.
 */
export function syncModelInventory(): Promise<ModelInventoryItem[]> {
  if (inFlightModelSync) {
    queuedModelSync = true;
    return inFlightModelSync;
  }

  const run = (async () => {
    try {
      let result = await runSyncModelInventoryOnce();
      while (queuedModelSync) {
        queuedModelSync = false;
        result = await runSyncModelInventoryOnce();
      }
      return result;
    } finally {
      inFlightModelSync = null;
    }
  })();

  inFlightModelSync = run;
  return run;
}

async function runSyncModelInventoryOnce(): Promise<ModelInventoryItem[]> {
  interface ScannedDiskFile {
    fullPath: string;
    filename: string;
    relativeToCategory: string;
    modelType: ModelType;
    size: number;
  }

  const walkModelRoot = async (
    rootDir: string,
    defaultType: ModelType,
    includeSubfolderRelPath: boolean
  ): Promise<Map<string, ScannedDiskFile>> => {
    const found = new Map<string, ScannedDiskFile>();
    if (!rootDir) return found;

    const entries = await walkDirectoryFilesAsync(rootDir, {
      extensions: MODEL_EXTS,
      includeStat: true,
      minSizeBytes: 1,
      initialModelType: defaultType,
      modelTypeByDirName: MODEL_DIR_TYPE_MAP,
    });

    for (const entry of entries) {
      const key = entry.filename.toLowerCase();
      if (!found.has(key)) {
        found.set(key, {
          fullPath: entry.fullPath,
          filename: entry.filename,
          relativeToCategory: includeSubfolderRelPath
            ? entry.relativeToCategory || entry.filename
            : entry.filename,
          modelType: entry.modelType,
          size: entry.size,
        });
      }
    }
    return found;
  };

  const downloadsDirResolved = path.resolve(appConfig.downloadsDir || '');
  const comfyDirResolved = path.resolve(appConfig.comfyuiModelsDir || '');
  const dirsOverlap =
    Boolean(downloadsDirResolved && comfyDirResolved) &&
    (downloadsDirResolved === comfyDirResolved ||
      downloadsDirResolved.startsWith(comfyDirResolved + path.sep));

  const [comfyModelsDirExists, downloadsDirExists, comfyDiskMap, downloadsDiskMap] =
    await Promise.all([
      pathExistsAsync(appConfig.comfyuiModelsDir),
      pathExistsAsync(appConfig.downloadsDir),
      walkModelRoot(appConfig.comfyuiModelsDir, 'other', true),
      dirsOverlap
        ? Promise.resolve(new Map<string, ScannedDiskFile>())
        : walkModelRoot(appConfig.downloadsDir, 'lora', false),
    ]);

  // Query live ComfyUI /object_info when reachable — authoritative runtime list
  let comfyApiOnline = false;
  const comfyApiMap = new Map<
    string,
    { filename: string; rawName: string; modelType: ModelType }
  >();

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(`${appConfig.comfyuiUrl}/object_info`, { signal: controller.signal });
    clearTimeout(timer);

    if (res.ok) {
      comfyApiOnline = true;
      const objInfo = (await res.json()) as Record<string, any>;
      const extractList = (nodeName: string, inputKey: string, mType: ModelType) => {
        const list = extractComfyObjectInfoChoices(objInfo, nodeName, inputKey);
        for (const rawEntry of list) {
          const normalizedRaw = rawEntry.replace(/\\/g, '/').trim();
          const filename = normalizedRaw.split('/').pop() || normalizedRaw;
          const key = filename.toLowerCase();
          if (!comfyApiMap.has(key)) {
            comfyApiMap.set(key, { filename, rawName: normalizedRaw, modelType: mType });
          }
        }
      };

      extractList('CheckpointLoaderSimple', 'ckpt_name', 'checkpoint');
      extractList('LoraLoader', 'lora_name', 'lora');
      extractList('VAELoader', 'vae_name', 'vae');
      extractList('ControlNetLoader', 'control_net_name', 'controlnet');
      extractList('UpscaleModelLoader', 'model_name', 'upscaler');
      extractList('CLIPLoader', 'clip_name', 'clip');
      extractList('DualCLIPLoader', 'clip_name1', 'clip');
      extractList('DualCLIPLoader', 'clip_name2', 'clip');
      extractList('CLIPLoaderGGUF', 'clip_name', 'clip');
      extractList('UNETLoader', 'unet_name', 'diffusion');
      extractList('UnetLoaderGGUF', 'unet_name', 'diffusion');
    }
  } catch {
    // Offline operation is expected and supported
  }

  const allSeenKeys = new Set<string>([
    ...comfyDiskMap.keys(),
    ...downloadsDiskMap.keys(),
    ...comfyApiMap.keys(),
  ]);
  const verifiedInstalledKeys = new Set<string>();

  const existingByFilename = new Map<string, ExistingModelLookupRow>();
  let existingInstalledCount = 0;
  for (const row of db
    .prepare(
      `SELECT id, filename, file_path, file_size, sha256_hash, autov2_hash,
              is_installed, comfyui_path, download_file_path
       FROM models`
    )
    .all() as ExistingModelLookupRow[]) {
    existingByFilename.set(String(row.filename).toLowerCase(), row);
    if (row.is_installed) existingInstalledCount += 1;
  }

  let inventoryChanged = false;

  for (const key of allSeenKeys) {
    const comfyDisk = comfyDiskMap.get(key) || null;
    const dlDisk = downloadsDiskMap.get(key) || null;
    const apiEntry = comfyApiMap.get(key) || null;

    // If present in both DOWNLOADS_DIR and COMFYUI_MODELS_DIR (not yet in /object_info), verify complete copy by size
    const hasCompleteComfyDiskCopy = Boolean(
      comfyDisk && (!dlDisk || comfyDisk.size === dlDisk.size)
    );
    const isComfyAvailable = Boolean(apiEntry || hasCompleteComfyDiskCopy);

    const primaryDisk = comfyDisk || dlDisk;
    const canonicalFilename =
      apiEntry?.filename || primaryDisk?.filename || key;
    const resolvedType: ModelType =
      apiEntry?.modelType ||
      (comfyDisk && comfyDisk.modelType !== 'other' ? comfyDisk.modelType : null) ||
      dlDisk?.modelType ||
      'other';
    const resolvedPath = comfyDisk?.fullPath || dlDisk?.fullPath || null;
    const resolvedSize = comfyDisk?.size ?? dlDisk?.size ?? null;
    const comfyuiPath = isComfyAvailable
      ? apiEntry?.rawName || comfyDisk?.relativeToCategory || canonicalFilename
      : null;
    const downloadFilePath = dlDisk?.fullPath || null;

    const existing = existingByFilename.get(key);
    let sha256: string | null = existing?.sha256_hash || null;
    let autov2: string | null = existing?.autov2_hash || null;
    if (primaryDisk && (!sha256 || existing?.file_size !== primaryDisk.size)) {
      const computed = await computeModelHashesIfFeasible(primaryDisk.fullPath, primaryDisk.size);
      sha256 = computed.sha256;
      autov2 = computed.autov2;
    }

    const sourceType = apiEntry && !comfyDisk && !dlDisk ? 'comfyui_api' : 'filesystem';
    const installedFlag = isComfyAvailable ? 1 : 0;

    if (isComfyAvailable) {
      verifiedInstalledKeys.add(key);
    }

    const nextFilePath = resolvedPath ?? existing?.file_path ?? null;
    const nextFileSize = resolvedSize ?? existing?.file_size ?? null;
    if (
      !existing ||
      Boolean(existing.is_installed) !== Boolean(installedFlag) ||
      (existing.comfyui_path || null) !== comfyuiPath ||
      (existing.download_file_path || null) !== downloadFilePath ||
      (existing.file_path || null) !== nextFilePath ||
      (existing.file_size ?? null) !== nextFileSize
    ) {
      inventoryChanged = true;
    }

    db.prepare(
      `INSERT INTO models
        (name, filename, model_type, file_path, file_size, sha256_hash, autov2_hash, is_installed, source_type, comfyui_path, download_file_path, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(filename) DO UPDATE SET
         model_type = CASE WHEN excluded.model_type != 'other' THEN excluded.model_type ELSE models.model_type END,
         file_path = COALESCE(excluded.file_path, models.file_path),
         file_size = COALESCE(excluded.file_size, models.file_size),
         sha256_hash = COALESCE(excluded.sha256_hash, models.sha256_hash),
         autov2_hash = COALESCE(excluded.autov2_hash, models.autov2_hash),
         is_installed = excluded.is_installed,
         source_type = CASE WHEN excluded.source_type = 'filesystem' THEN 'filesystem' ELSE models.source_type END,
         comfyui_path = excluded.comfyui_path,
         download_file_path = excluded.download_file_path,
         last_seen_at = datetime('now')`
    ).run(
      canonicalFilename.replace(/\.(safetensors|ckpt|pt|pth|bin|gguf|sft)$/i, ''),
      canonicalFilename,
      resolvedType,
      resolvedPath,
      resolvedSize,
      sha256,
      autov2,
      installedFlag,
      sourceType,
      comfyuiPath,
      downloadFilePath
    );
  }

  // Safeguard: never wipe installed flags if ComfyUI is offline and COMFYUI_MODELS_DIR looks empty
  // (e.g. host reboot where Docker booted before the models bind/network mount populated).
  const hasAuthoritativeUninstallSource =
    comfyApiOnline || (comfyModelsDirExists && comfyDiskMap.size > 0);

  if (hasAuthoritativeUninstallSource) {
    for (const [key, existing] of existingByFilename.entries()) {
      if (!verifiedInstalledKeys.has(key)) {
        const dlEntry = downloadsDiskMap.get(key) || null;
        const nextDlPath = dlEntry?.fullPath || null;
        if (
          Boolean(existing.is_installed) ||
          existing.comfyui_path !== null ||
          (existing.download_file_path || null) !== nextDlPath
        ) {
          inventoryChanged = true;
          db.prepare(
            `UPDATE models
             SET is_installed = 0,
                 comfyui_path = NULL,
                 download_file_path = ?
             WHERE LOWER(filename) = ?`
          ).run(nextDlPath, key);
        }
      }
    }
  } else {
    if (existingInstalledCount > 0 && comfyModelsDirExists && comfyDiskMap.size === 0) {
      logger.warn(
        'ModelSync',
        `COMFYUI_MODELS_DIR (${appConfig.comfyuiModelsDir}) returned 0 files while ComfyUI is offline; preserving ${existingInstalledCount} existing installed model(s)`
      );
    }
    if (downloadsDirExists) {
      // Keep download_file_path accurate while preserving installed flags until mount/ComfyUI recovers
      for (const [key, existing] of existingByFilename.entries()) {
        const dlEntry = downloadsDiskMap.get(key) || null;
        const nextDlPath = dlEntry?.fullPath || null;
        if ((existing.download_file_path || null) !== nextDlPath) {
          inventoryChanged = true;
          db.prepare(`UPDATE models SET download_file_path = ? WHERE LOWER(filename) = ?`).run(
            nextDlPath,
            key
          );
        }
      }
    }
  }

  // Only recompute image dependencies and notify clients when inventory actually changed (or on first boot sync)
  if (inventoryChanged || !hasCompletedInitialDependencySync) {
    hasCompletedInitialDependencySync = true;
    const allImgIds = db.prepare('SELECT id FROM images WHERE is_missing = 0').all() as { id: number }[];
    for (const row of allImgIds) {
      recomputeImageDependencyStatus(row.id);
    }
    invalidateInstalledModelsCache();
    invalidateStorageUsageStatsCache();
    if (inventoryChanged) {
      notifyWorkspaceDataChanged();
    }
  }

  return listModelInventory();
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

      return rows.map((r) => {
        const isInstalled = Boolean(r.is_installed);
        const downloadFilePath = r.download_file_path || null;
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
          civitaiDescription: null,
          previewImages: parsePreviewImagesJson(r.preview_images_json, r.id).slice(0, 1),
          civitaiFetchedAt: r.civitai_fetched_at || null,
          hfRepoId: r.hf_repo_id || null,
          userNotes: r.user_notes || null,
          nickname: r.nickname || null,
          mentionEnabled: Boolean(r.mention_enabled),
          llmDescription: r.llm_description || null,
          averageRating: 0,
          lastSeenAt: r.last_seen_at,
          dependentImageCount: 0,
          dependentWorkflowCount: 0,
          civitaiCreatorUsername: r.civitai_creator_username || null,
          isOwnCivitaiUpload: Boolean(r.is_own_civitai_upload),
          civitaiStats: null,
          civitaiComments: [],
          civitaiStatsSyncedAt: r.civitai_stats_synced_at || null,
        };
      });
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

    return rows.map((r) => {
      const isInstalled = Boolean(r.is_installed);
      const downloadFilePath = r.download_file_path || null;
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
        civitaiDescription: r.civitai_description || null,
        previewImages: parsePreviewImagesJson(r.preview_images_json, r.id),
        civitaiFetchedAt: r.civitai_fetched_at || null,
        hfRepoId: r.hf_repo_id || null,
        userNotes: r.user_notes || null,
        nickname: r.nickname || null,
        mentionEnabled: Boolean(r.mention_enabled),
        llmDescription: r.llm_description || null,
        averageRating: Number(r.avgRating ? Number(r.avgRating).toFixed(2) : 0),
        lastSeenAt: r.last_seen_at,
        dependentImageCount: Number(r.dependentImageCount || 0),
        dependentWorkflowCount: Number(r.dependentWorkflowCount || 0),
        civitaiCreatorUsername: r.civitai_creator_username || null,
        isOwnCivitaiUpload: Boolean(r.is_own_civitai_upload),
        civitaiStats: parseCivitaiStatsJson(r.civitai_stats_json),
        civitaiComments: parseCivitaiCommentsJson(r.civitai_comments_json),
        civitaiStatsSyncedAt: r.civitai_stats_synced_at || null,
      };
    });
  });
}

/**
 * Persists visibility (hidden vs shown across Explorer, @mention, Agent, and pickers) for a LoRA.
 */
export function updateLoraVisibility(loraName: string, isHidden: boolean): void {
  const cleanName = loraName.trim();
  const hiddenFlag = isHidden ? 1 : 0;

  db.prepare(
    `INSERT INTO models (name, filename, model_type, lora_category, is_hidden)
     VALUES (?, ?, 'lora', 'unclassified', ?)
     ON CONFLICT(filename) DO UPDATE SET
       is_hidden = excluded.is_hidden`
  ).run(cleanName.replace(/\.(safetensors|pt|ckpt)$/i, ''), cleanName, hiddenFlag);
  invalidateInstalledModelsCache();
}

/**
 * Updates Quick Gen @mention settings (nickname, strengths, trigger word, description)
 * with nickname uniqueness checks and strength clamping.
 */
export function updateLoraMentionConfig(input: LoraMentionConfigInput): void {
  const {
    loraName,
    name,
    mentionEnabled,
    nickname,
    defaultModelStrength,
    defaultClipStrength,
    triggerWord,
    llmDescription,
  } = input;

  const existingRow = db
    .prepare(
      `SELECT id, name, filename, nickname, mention_enabled, default_model_strength, default_clip_strength, trigger_word, llm_description
       FROM models WHERE LOWER(filename) = LOWER(?)`
    )
    .get(loraName) as
    | {
        id: number;
        name: string;
        filename: string;
        nickname: string | null;
        mention_enabled: number;
        default_model_strength: number | null;
        default_clip_strength: number | null;
        trigger_word: string | null;
        llm_description: string | null;
      }
    | undefined;

  let nextName = existingRow?.name ?? loraName.replace(/\.(safetensors|pt|ckpt)$/i, '');
  if (name !== undefined) {
    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (!cleanName) {
      throw new Error('Model name cannot be empty');
    }
    nextName = cleanName;
  }

  const cleanNick =
    nickname !== undefined
      ? typeof nickname === 'string'
        ? nickname.trim().replace(/^@+/, '').toLowerCase() || null
        : null
      : (existingRow?.nickname ?? null);

  if (cleanNick) {
    const existing = db
      .prepare(
        `SELECT filename FROM models WHERE LOWER(nickname) = ? AND LOWER(filename) != LOWER(?)`
      )
      .get(cleanNick, loraName) as { filename: string } | undefined;
    if (existing) {
      throw new Error(`Nickname "@${cleanNick}" is already assigned to ${existing.filename}`);
    }
  }

  const cleanTriggerWord =
    triggerWord !== undefined
      ? typeof triggerWord === 'string'
        ? triggerWord.trim() || null
        : null
      : (existingRow?.trigger_word ?? null);

  const cleanLlmDescription =
    llmDescription !== undefined
      ? typeof llmDescription === 'string'
        ? llmDescription.trim() || null
        : null
      : (existingRow?.llm_description ?? null);

  const cleanModelStr =
    defaultModelStrength !== undefined && !Number.isNaN(Number(defaultModelStrength))
      ? Math.max(-10.0, Math.min(10.0, Number(defaultModelStrength)))
      : (existingRow?.default_model_strength ?? 1.0);
  const cleanClipStr =
    defaultClipStrength !== undefined && !Number.isNaN(Number(defaultClipStrength))
      ? Math.max(-10.0, Math.min(10.0, Number(defaultClipStrength)))
      : (existingRow?.default_clip_strength ?? 1.0);
  const isMention =
    mentionEnabled !== undefined ? (mentionEnabled ? 1 : 0) : (existingRow?.mention_enabled ?? 0);

  if (existingRow) {
    db.prepare(
      `UPDATE models
       SET name = ?,
           nickname = ?,
           mention_enabled = ?,
           default_model_strength = ?,
           default_clip_strength = ?,
           trigger_word = ?,
           llm_description = ?
       WHERE id = ?`
    ).run(
      nextName,
      cleanNick,
      isMention,
      cleanModelStr,
      cleanClipStr,
      cleanTriggerWord,
      cleanLlmDescription,
      existingRow.id
    );
  } else {
    db.prepare(
      `INSERT INTO models (name, filename, model_type, lora_category, nickname, mention_enabled, default_model_strength, default_clip_strength, trigger_word, llm_description)
       VALUES (?, ?, 'lora', 'unclassified', ?, ?, ?, ?, ?, ?)`
    ).run(
      nextName,
      loraName,
      cleanNick,
      isMention,
      cleanModelStr,
      cleanClipStr,
      cleanTriggerWord,
      cleanLlmDescription
    );
  }
  invalidateInstalledModelsCache();
}

/**
 * Toggles visibility (hidden vs shown) for any model row by numeric ID.
 */
export function updateModelVisibility(modelId: number, isHidden: boolean): void {
  const result = db
    .prepare(`UPDATE models SET is_hidden = ? WHERE id = ?`)
    .run(isHidden ? 1 : 0, modelId);
  if (result.changes === 0) {
    throw new Error(`Model #${modelId} not found`);
  }
  invalidateInstalledModelsCache();
}

/**
 * Updates user-facing @mention settings, Details & Strengths (llm_description),
 * and personal user notes for a base/utility model by numeric ID.
 */
export function updateModelConfig(
  modelId: number,
  input: {
    name?: unknown;
    mentionEnabled?: unknown;
    nickname?: unknown;
    llmDescription?: unknown;
    userNotes?: unknown;
  }
): void {
  const existingRow = db
    .prepare(
      `SELECT id, name, filename, nickname, mention_enabled, llm_description, user_notes
       FROM models WHERE id = ?`
    )
    .get(modelId) as
    | {
        id: number;
        name: string;
        filename: string;
        nickname: string | null;
        mention_enabled: number;
        llm_description: string | null;
        user_notes: string | null;
      }
    | undefined;

  if (!existingRow) {
    throw new Error(`Model #${modelId} not found`);
  }

  let nextName = existingRow.name;
  if (input.name !== undefined) {
    const cleanName = typeof input.name === 'string' ? input.name.trim() : '';
    if (!cleanName) {
      throw new Error('Model name cannot be empty');
    }
    nextName = cleanName;
  }

  const cleanNick =
    input.nickname !== undefined
      ? typeof input.nickname === 'string'
        ? input.nickname.trim().replace(/^@+/, '').toLowerCase() || null
        : null
      : (existingRow.nickname ?? null);

  if (cleanNick) {
    const conflict = db
      .prepare(`SELECT filename FROM models WHERE LOWER(nickname) = ? AND id != ?`)
      .get(cleanNick, modelId) as { filename: string } | undefined;
    if (conflict) {
      throw new Error(`Nickname "@${cleanNick}" is already assigned to ${conflict.filename}`);
    }
  }

  const isMention =
    input.mentionEnabled !== undefined
      ? input.mentionEnabled
        ? 1
        : 0
      : (existingRow.mention_enabled ?? 0);

  const cleanDetails =
    input.llmDescription !== undefined
      ? typeof input.llmDescription === 'string'
        ? input.llmDescription.trim() || null
        : null
      : (existingRow.llm_description ?? null);

  const cleanUserNotes =
    input.userNotes !== undefined
      ? typeof input.userNotes === 'string'
        ? input.userNotes.trim() || null
        : null
      : (existingRow.user_notes ?? null);

  db.prepare(
    `UPDATE models
     SET name = ?,
         nickname = ?,
         mention_enabled = ?,
         llm_description = ?,
         user_notes = ?
     WHERE id = ?`
  ).run(nextName, cleanNick, isMention, cleanDetails, cleanUserNotes, modelId);
  invalidateInstalledModelsCache();
}
