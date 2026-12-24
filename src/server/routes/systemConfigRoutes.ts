import { Router } from 'express';
import fs from 'fs';
import path from 'path';
import { db } from '../db.ts';
import { appConfig } from '../config.ts';
import {
  getActiveScanStatus,
  runDirectoryScan,
  startFilesystemWatcher,
  verifyAndRepairThumbnails,
} from '../services/scannerService.ts';
import {
  scheduleDebouncedModelSync,
  startModelFilesystemWatcher,
} from '../services/modelWatcherService.ts';
import { configureScheduledBackups } from '../services/backupService.ts';
import { getVisualTaggerStatus } from '../services/visualTaggerService.ts';
import {
  getModelCleanupSettings,
  getModelCleanupStatus,
} from '../services/modelCleanupService.ts';
import {
  getBoolSetting,
  getJsonSetting,
  getSettingsMap,
  setSettings,
} from '../services/settingsService.ts';
import { normalizePillTypeSettings } from '../../shared/pillSettings.ts';
import type {
  ComfyUiInstanceRecord,
  HealthConfigSnapshot,
  UpdateConfigPayload,
} from '../../shared/apiTypes.ts';
import { getErrorMessage } from '../utils/httpError.ts';

export const systemConfigRouter = Router();

/**
 * Builds the client-safe runtime config snapshot without exposing server-side API keys or tokens.
 */
function buildSafeConfigSnapshot(): HealthConfigSnapshot {
  const settingsMap = getSettingsMap([
    'quick_gen_box_enabled',
    'save_uploaded_prompt_images',
    'save_civitai_import_images',
    'allow_civitai_share_uncharacterized',
    'civitai_activity_notifications_enabled',
    'insert_couchy_metadata_on_export',
    'insert_civitai_metadata_on_export',
    'gallery_pill_colors_enabled',
    'pill_type_settings_json',
  ]);
  const cleanupSettings = getModelCleanupSettings();

  return {
    comfyuiUrl: appConfig.comfyuiUrl,
    comfyuiOutputDir: appConfig.comfyuiOutputDir,
    comfyuiModelsDir: appConfig.comfyuiModelsDir,
    databasePath: appConfig.databasePath,
    thumbnailPath: appConfig.thumbnailPath,
    localModelsDir: appConfig.localModelsDir,
    downloadsDir: appConfig.downloadsDir,
    uploadedImagesDir: appConfig.uploadedImagesDir,
    hasCivitaiKey: Boolean(appConfig.civitaiApiKey),
    hasHfToken: Boolean(appConfig.hfApiToken),
    authEnabled: Boolean(appConfig.authEnabled),
    scheduledBackupHours: appConfig.scheduledBackupHours,
    quickGenBoxEnabled: getBoolSetting('quick_gen_box_enabled', true, settingsMap),
    saveUploadedPromptImages: getBoolSetting('save_uploaded_prompt_images', false, settingsMap),
    saveCivitaiImportImages: getBoolSetting('save_civitai_import_images', true, settingsMap),
    allowCivitaiShareUncharacterized: getBoolSetting(
      'allow_civitai_share_uncharacterized',
      false,
      settingsMap
    ),
    civitaiActivityNotificationsEnabled: getBoolSetting(
      'civitai_activity_notifications_enabled',
      true,
      settingsMap
    ),
    insertCouchyMetadataOnExport: getBoolSetting(
      'insert_couchy_metadata_on_export',
      false,
      settingsMap
    ),
    insertCivitaiMetadataOnExport: getBoolSetting(
      'insert_civitai_metadata_on_export',
      false,
      settingsMap
    ),
    galleryPillColorsEnabled: getBoolSetting('gallery_pill_colors_enabled', false, settingsMap),
    pillTypeSettings: normalizePillTypeSettings(
      getJsonSetting<unknown>('pill_type_settings_json', null, settingsMap)
    ),
    autoCleanCopiedModels: cleanupSettings.enabled,
    autoCleanCopiedModelsHours: cleanupSettings.retentionHours,
  };
}

function validateHttpUrl(rawUrl: unknown, fieldName: string): string {
  const trimmed = String(rawUrl ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) {
    throw new Error(`${fieldName} cannot be empty.`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`${fieldName} must be a valid HTTP or HTTPS URL.`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${fieldName} must use http:// or https://.`);
  }
  return trimmed;
}

function validateAbsoluteDirectoryPath(rawPath: unknown, fieldName: string): string {
  const trimmed = String(rawPath ?? '').trim();
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error(`${fieldName} is invalid.`);
  }
  if (!path.isAbsolute(trimmed)) {
    throw new Error(`${fieldName} must be an absolute path.`);
  }
  return path.resolve(trimmed);
}

/**
 * GET /api/health
 * Health check and high-level system statistics.
 */
systemConfigRouter.get('/health', (req, res) => {
  // Keep Docker healthchecks green without leaking library stats or paths while signed out
  if (appConfig.authEnabled && !req.authUser) {
    res.json({ status: 'ok', authEnabled: true });
    return;
  }

  const imgCount = (
    db
      .prepare(
        'SELECT COUNT(*) AS c FROM images WHERE is_missing = 0 AND COALESCE(is_uploaded_reference, 0) = 0'
      )
      .get() as { c: number }
  ).c;
  const charCount = (db.prepare('SELECT COUNT(*) AS c FROM characters').get() as { c: number }).c;
  const loraCount = (
    db.prepare("SELECT COUNT(*) AS c FROM models WHERE model_type = 'lora'").get() as { c: number }
  ).c;
  const wfCount = (db.prepare('SELECT COUNT(*) AS c FROM workflows').get() as { c: number }).c;
  const comfyRow = db
    .prepare('SELECT * FROM comfyui_instances WHERE is_default = 1')
    .get() as ComfyUiInstanceRecord | undefined;

  res.json({
    status: 'ok',
    authEnabled: Boolean(appConfig.authEnabled),
    counts: {
      images: imgCount,
      characters: charCount,
      loras: loraCount,
      workflows: wfCount,
    },
    config: buildSafeConfigSnapshot(),
    comfyuiInstance: comfyRow || null,
    activeScan: getActiveScanStatus(),
    visualTagger: getVisualTaggerStatus(),
    modelCleanup: getModelCleanupStatus(),
  });
});

/**
 * PATCH /api/config
 * Updates runtime configurable paths, ComfyUI connection URL, or UI preferences.
 */
systemConfigRouter.patch('/config', (req, res) => {
  try {
    const {
      comfyuiUrl,
      comfyuiOutputDir,
      comfyuiModelsDir,
      downloadsDir,
      scheduledBackupHours,
      quickGenBoxEnabled,
      saveUploadedPromptImages,
      saveCivitaiImportImages,
      allowCivitaiShareUncharacterized,
      civitaiActivityNotificationsEnabled,
      insertCouchyMetadataOnExport,
      insertCivitaiMetadataOnExport,
      galleryPillColorsEnabled,
      pillTypeSettings,
    } = (req.body || {}) as UpdateConfigPayload;

    // Validate all inputs before applying mutations so failed requests leave config intact
    const nextComfyUrl =
      comfyuiUrl !== undefined && String(comfyuiUrl).trim() !== ''
        ? validateHttpUrl(comfyuiUrl, 'comfyuiUrl')
        : null;
    const nextOutputDir =
      comfyuiOutputDir !== undefined && String(comfyuiOutputDir).trim() !== ''
        ? validateAbsoluteDirectoryPath(comfyuiOutputDir, 'comfyuiOutputDir')
        : null;
    const nextModelsDir =
      comfyuiModelsDir !== undefined && String(comfyuiModelsDir).trim() !== ''
        ? validateAbsoluteDirectoryPath(comfyuiModelsDir, 'comfyuiModelsDir')
        : null;
    const nextDownloadsDir =
      downloadsDir !== undefined && String(downloadsDir).trim() !== ''
        ? validateAbsoluteDirectoryPath(downloadsDir, 'downloadsDir')
        : null;

    let nextBackupHours: number | null = null;
    if (scheduledBackupHours !== undefined) {
      const parsedHours = Number(scheduledBackupHours);
      if (!Number.isFinite(parsedHours) || parsedHours < 0 || parsedHours > 500) {
        throw new Error('scheduledBackupHours must be between 0 and 500.');
      }
      nextBackupHours = parsedHours;
    }

    if (nextComfyUrl) {
      appConfig.comfyuiUrl = nextComfyUrl;
      db.prepare('UPDATE comfyui_instances SET base_url = ? WHERE is_default = 1').run(
        appConfig.comfyuiUrl
      );
    }
    if (nextOutputDir) {
      fs.mkdirSync(nextOutputDir, { recursive: true });
      appConfig.comfyuiOutputDir = nextOutputDir;
      startFilesystemWatcher();
    }
    if (nextModelsDir) {
      fs.mkdirSync(nextModelsDir, { recursive: true });
      appConfig.comfyuiModelsDir = nextModelsDir;
      startModelFilesystemWatcher();
      scheduleDebouncedModelSync('config-updated', 250);
    }
    if (nextDownloadsDir) {
      fs.mkdirSync(nextDownloadsDir, { recursive: true });
      appConfig.downloadsDir = nextDownloadsDir;
    }
    if (nextBackupHours !== null) {
      configureScheduledBackups(nextBackupHours);
    }

    const settingUpdates: [string, string][] = [];
    if (quickGenBoxEnabled !== undefined) {
      settingUpdates.push(['quick_gen_box_enabled', quickGenBoxEnabled ? '1' : '0']);
    }
    if (saveUploadedPromptImages !== undefined) {
      settingUpdates.push(['save_uploaded_prompt_images', saveUploadedPromptImages ? '1' : '0']);
    }
    if (saveCivitaiImportImages !== undefined) {
      settingUpdates.push(['save_civitai_import_images', saveCivitaiImportImages ? '1' : '0']);
    }
    if (allowCivitaiShareUncharacterized !== undefined) {
      settingUpdates.push([
        'allow_civitai_share_uncharacterized',
        allowCivitaiShareUncharacterized ? '1' : '0',
      ]);
    }
    if (civitaiActivityNotificationsEnabled !== undefined) {
      settingUpdates.push([
        'civitai_activity_notifications_enabled',
        civitaiActivityNotificationsEnabled ? '1' : '0',
      ]);
    }
    if (insertCouchyMetadataOnExport !== undefined) {
      settingUpdates.push([
        'insert_couchy_metadata_on_export',
        insertCouchyMetadataOnExport ? '1' : '0',
      ]);
    }
    if (insertCivitaiMetadataOnExport !== undefined) {
      settingUpdates.push([
        'insert_civitai_metadata_on_export',
        insertCivitaiMetadataOnExport ? '1' : '0',
      ]);
    }
    if (galleryPillColorsEnabled !== undefined) {
      settingUpdates.push(['gallery_pill_colors_enabled', galleryPillColorsEnabled ? '1' : '0']);
    }
    if (pillTypeSettings !== undefined) {
      const normalized = normalizePillTypeSettings(pillTypeSettings);
      settingUpdates.push(['pill_type_settings_json', JSON.stringify(normalized)]);
    }
    setSettings(settingUpdates);

    res.json({ ok: true, config: buildSafeConfigSnapshot() });
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to update configuration') });
  }
});

/**
 * POST /api/scans/trigger
 * Triggers a directory scan ('incremental', 'full', 'reconcile', or 'rebuild_metadata').
 */
systemConfigRouter.post('/scans/trigger', async (req, res) => {
  try {
    const scanType = (req.body?.scanType || 'incremental') as
      | 'incremental'
      | 'full'
      | 'reconcile'
      | 'rebuild_metadata';
    const jobId = await runDirectoryScan(scanType);
    res.json({ jobId, scan: getActiveScanStatus() });
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to start scan') });
  }
});

/**
 * GET /api/scans
 * Returns active scan and recent scan history.
 */
systemConfigRouter.get('/scans', (_req, res) => {
  const history = db.prepare('SELECT * FROM scan_jobs ORDER BY id DESC LIMIT 20').all();
  res.json({ active: getActiveScanStatus(), history });
});

/**
 * POST /api/thumbnails/verify
 * Verifies WebP thumbnail headers/sizes and atomically repairs missing or corrupt files.
 */
systemConfigRouter.post('/thumbnails/verify', async (req, res) => {
  try {
    const mode = req.body?.mode === 'recent' ? 'recent' : 'full';
    const recentHours =
      typeof req.body?.recentHours === 'number' && Number.isFinite(req.body.recentHours)
        ? req.body.recentHours
        : undefined;
    const result = await verifyAndRepairThumbnails({ mode, recentHours });
    res.json(result);
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to verify thumbnails') });
  }
});
