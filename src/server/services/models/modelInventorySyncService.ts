import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { db } from '../../db.ts';
import { appConfig } from '../../config.ts';
import { logger } from '../../logger.ts';
import {
  MODEL_DIR_TYPE_MAP,
  MODEL_EXTS,
  pathExistsAsync,
  walkDirectoryFilesAsync,
} from '../fsWalkService.ts';
import { recomputeImageDependencyStatus } from '../scannerService.ts';
import { invalidateInstalledModelsCache } from '../civitai/models/civitaiModelEnrichmentService.ts';
import { invalidateStorageUsageStatsCache } from '../storageStatsService.ts';
import { notifyWorkspaceDataChanged } from '../liveMonitor/liveMonitorState.ts';
import { listModelInventory } from './modelInventoryQuery.ts';
import type { ModelInventoryItem, ModelType } from '../../../shared/types.ts';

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

interface ScannedDiskFile {
  fullPath: string;
  filename: string;
  relativeToCategory: string;
  modelType: ModelType;
  size: number;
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

async function walkModelRoot(
  rootDir: string,
  defaultType: ModelType,
  includeSubfolderRelPath: boolean
): Promise<Map<string, ScannedDiskFile>> {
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
}

/**
 * Queries live ComfyUI /object_info when reachable for the authoritative runtime model list.
 */
async function fetchComfyApiModelMap(): Promise<{
  online: boolean;
  map: Map<string, { filename: string; rawName: string; modelType: ModelType }>;
}> {
  const comfyApiMap = new Map<
    string,
    { filename: string; rawName: string; modelType: ModelType }
  >();

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(`${appConfig.comfyuiUrl}/object_info`, { signal: controller.signal });
    clearTimeout(timer);

    if (!res.ok) return { online: false, map: comfyApiMap };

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

    return { online: true, map: comfyApiMap };
  } catch {
    // Offline operation is expected and supported
    return { online: false, map: comfyApiMap };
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

/**
 * Waits for any in-flight model inventory sync pass to finish without scheduling an extra repeat pass.
 */
export async function waitForActiveModelInventorySync(): Promise<void> {
  if (!inFlightModelSync) return;
  queuedModelSync = false;
  try {
    await inFlightModelSync;
  } catch {
    // Sync errors are handled by the caller that triggered the scan
  }
}

async function runSyncModelInventoryOnce(): Promise<ModelInventoryItem[]> {
  const downloadsDirResolved = path.resolve(appConfig.downloadsDir || '');
  const comfyDirResolved = path.resolve(appConfig.comfyuiModelsDir || '');
  const dirsOverlap =
    Boolean(downloadsDirResolved && comfyDirResolved) &&
    (downloadsDirResolved === comfyDirResolved ||
      downloadsDirResolved.startsWith(comfyDirResolved + path.sep));

  const [comfyModelsDirExists, downloadsDirExists, comfyDiskMap, downloadsDiskMap, comfyApi] =
    await Promise.all([
      pathExistsAsync(appConfig.comfyuiModelsDir),
      pathExistsAsync(appConfig.downloadsDir),
      walkModelRoot(appConfig.comfyuiModelsDir, 'other', true),
      dirsOverlap
        ? Promise.resolve(new Map<string, ScannedDiskFile>())
        : walkModelRoot(appConfig.downloadsDir, 'lora', false),
      fetchComfyApiModelMap(),
    ]);

  const comfyApiOnline = comfyApi.online;
  const comfyApiMap = comfyApi.map;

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
    const canonicalFilename = apiEntry?.filename || primaryDisk?.filename || key;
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
