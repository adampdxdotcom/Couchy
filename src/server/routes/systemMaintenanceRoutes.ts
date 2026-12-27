import path from 'path';
import { Router } from 'express';
import { db } from '../db.ts';
import {
  createDatabaseBackup,
  listDatabaseBackups,
  resolveBackupFilePath,
} from '../services/backupService.ts';
import {
  BackupRestoreError,
  restoreDatabaseFromSnapshot,
  restoreDatabaseFromUploadedFile,
  streamRestoreUploadToTempFile,
} from '../services/backupRestoreService.ts';
import { requireRole } from '../middleware/authMiddleware.ts';
import {
  controlVisualTaggerQueue,
  getVisualTaggerStatus,
  updateVisualTaggerConfig,
} from '../services/visualTaggerService.ts';
import {
  getModelCleanupStatus,
  scanAndCleanCopiedDownloads,
  updateModelCleanupSettings,
} from '../services/modelCleanupService.ts';
import {
  askReadmeHelpAssistant,
  getHelpDocsPayload,
} from '../services/helpDocsService.ts';
import { getGenerationStats } from '../services/statsService.ts';
import { getStorageUsageStats } from '../services/storageStatsService.ts';
import { getLibraryUsageStats } from '../services/libraryUsageStatsService.ts';
import {
  getGenerationReadiness,
  setDefaultWorkflowUnet,
} from '../services/readinessService.ts';
import { getCivitaiUserProfile } from '../services/civitai/profile/civitaiUserProfileService.ts';
import { getErrorMessage } from '../utils/httpError.ts';

export const systemMaintenanceRouter = Router();

/**
 * GET /api/backups
 */
systemMaintenanceRouter.get('/backups', (_req, res) => {
  const integrity = db.pragma('integrity_check', { simple: true });
  res.json({
    integrityOk: integrity === 'ok',
    backups: listDatabaseBackups(),
  });
});

/**
 * POST /api/backups/create
 */
systemMaintenanceRouter.post('/backups/create', async (req, res) => {
  try {
    const label = typeof req.body?.label === 'string' && req.body.label ? req.body.label : 'manual';
    const backup = await createDatabaseBackup(label);
    res.json({ backup });
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Backup failed') });
  }
});

/**
 * GET /api/backups/:filename/download
 * Streams a stored SQLite `.db` snapshot file as a browser download.
 */
systemMaintenanceRouter.get('/backups/:filename/download', (req, res) => {
  const filePath = resolveBackupFilePath(req.params.filename);
  if (!filePath) {
    res.status(404).json({ error: 'Backup file not found.' });
    return;
  }
  res.setHeader('Content-Type', 'application/octet-stream');
  res.download(filePath, path.basename(filePath));
});

/**
 * POST /api/backups/restore
 * Restores the live SQLite database from an existing stored snapshot in BACKUP_PATH.
 */
systemMaintenanceRouter.post('/backups/restore', requireRole('admin'), async (req, res) => {
  try {
    const filename = typeof req.body?.filename === 'string' ? req.body.filename.trim() : '';
    if (!filename) {
      res.status(400).json({ error: 'Backup filename is required.' });
      return;
    }
    const result = await restoreDatabaseFromSnapshot(filename);
    res.json({ ok: true, result });
  } catch (err: unknown) {
    if (err instanceof BackupRestoreError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: getErrorMessage(err, 'Database restore failed') });
  }
});

/**
 * POST /api/backups/restore-upload
 * Streams an uploaded SQLite `.db` binary directly to disk, validates it, and restores it live.
 */
systemMaintenanceRouter.post('/backups/restore-upload', requireRole('admin'), async (req, res) => {
  try {
    const contentType = String(req.headers['content-type'] || '').toLowerCase();
    if (contentType.includes('application/json')) {
      res.status(415).json({ error: 'Send raw SQLite binary data with Content-Type: application/octet-stream.' });
      return;
    }
    const rawHeaderName = req.headers['x-backup-filename'];
    const originalFilename = Array.isArray(rawHeaderName) ? rawHeaderName[0] : rawHeaderName;
    const tempUploadPath = await streamRestoreUploadToTempFile(req);
    const result = await restoreDatabaseFromUploadedFile(tempUploadPath, originalFilename);
    res.json({ ok: true, result });
  } catch (err: unknown) {
    if (err instanceof BackupRestoreError) {
      res.status(err.statusCode).json({ error: err.message });
      return;
    }
    res.status(500).json({ error: getErrorMessage(err, 'Uploaded database restore failed') });
  }
});

/**
 * GET /api/tagger/status
 * Returns current status of opt-in WD14 ONNX visual keyword tagger.
 */
systemMaintenanceRouter.get('/tagger/status', (_req, res) => {
  res.json(getVisualTaggerStatus());
});

/**
 * PATCH /api/tagger/config
 * Toggles visual keyword tagging on/off, updates confidence threshold, or sets device ('cpu' | 'gpu').
 */
systemMaintenanceRouter.patch('/tagger/config', (req, res) => {
  try {
    const status = updateVisualTaggerConfig(req.body || {});
    res.json(status);
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to update visual tagger settings') });
  }
});

/**
 * POST /api/tagger/control
 * Controls background queue ('pause' | 'resume' | 'scan_unindexed' | 'rescan_all').
 */
systemMaintenanceRouter.post('/tagger/control', (req, res) => {
  try {
    const action = req.body?.action;
    if (
      action !== 'pause' &&
      action !== 'resume' &&
      action !== 'scan_unindexed' &&
      action !== 'rescan_all'
    ) {
      res.status(400).json({ error: 'Invalid tagger control action' });
      return;
    }
    const status = controlVisualTaggerQueue(action);
    res.json(status);
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to control visual tagger queue') });
  }
});

/**
 * GET /api/models/cleanup
 * Returns Auto-Clean Copied Downloads settings and verified duplicate candidates.
 */
systemMaintenanceRouter.get('/models/cleanup', (_req, res) => {
  res.json(getModelCleanupStatus());
});

/**
 * PATCH /api/models/cleanup
 * Updates Auto-Clean Copied Downloads toggle and retention hours.
 */
systemMaintenanceRouter.patch('/models/cleanup', (req, res) => {
  try {
    const { enabled, retentionHours } = (req.body || {}) as {
      enabled?: unknown;
      retentionHours?: unknown;
    };
    updateModelCleanupSettings({
      enabled: enabled !== undefined ? Boolean(enabled) : undefined,
      retentionHours: retentionHours !== undefined ? Number(retentionHours) : undefined,
    });
    if (enabled === true) {
      setImmediate(() => {
        scanAndCleanCopiedDownloads().catch(() => {});
      });
    }
    res.json(getModelCleanupStatus());
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to update model cleanup settings') });
  }
});

/**
 * POST /api/models/cleanup/run
 * Runs a duplicate verification scan against COMFYUI_MODELS_DIR and optionally cleans due or all verified copies.
 */
systemMaintenanceRouter.post('/models/cleanup/run', async (req, res) => {
  try {
    const action = req.body?.action || 'scan';
    if (action !== 'scan' && action !== 'clean_due' && action !== 'clean_all') {
      res.status(400).json({ error: 'Invalid cleanup action' });
      return;
    }
    const result = await scanAndCleanCopiedDownloads({
      deleteEligible: action !== 'scan',
      forceImmediate: action === 'clean_all',
    });
    res.json(result);
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Model cleanup scan failed') });
  }
});

/**
 * GET /api/help/readme
 * Returns live stitched User Manual markdown (from docs/*.md, falling back to README.md) and section outline.
 */
systemMaintenanceRouter.get('/help/readme', (_req, res) => {
  try {
    res.json(getHelpDocsPayload());
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to load Help documentation') });
  }
});

/**
 * POST /api/help/ask
 * Answers user questions grounded in retrieved User Manual sections via the Local LLM.
 */
systemMaintenanceRouter.post('/help/ask', async (req, res) => {
  try {
    const messages = Array.isArray(req.body?.messages) ? req.body.messages : [];
    const result = await askReadmeHelpAssistant({ messages });
    res.json(result);
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Help Assistant request failed') });
  }
});

/**
 * GET /api/stats/generations
 * Returns bucketed generation counts (including rejected & archived images)
 * for a calendar day, week, month, or year.
 */
systemMaintenanceRouter.get('/stats/generations', (req, res) => {
  try {
    const period = typeof req.query.period === 'string' ? req.query.period : undefined;
    const granularity =
      typeof req.query.granularity === 'string' ? req.query.granularity : undefined;
    const anchorDate =
      typeof req.query.anchorDate === 'string' ? req.query.anchorDate : undefined;
    const tzOffsetRaw =
      typeof req.query.tzOffsetMinutes === 'string' ? Number(req.query.tzOffsetMinutes) : 0;

    const result = getGenerationStats({
      period,
      granularity,
      anchorDate,
      tzOffsetMinutes: Number.isFinite(tzOffsetRaw) ? tzOffsetRaw : 0,
    });
    res.json(result);
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to compute generation stats') });
  }
});

/**
 * GET /api/stats/storage
 * Returns ComfyUI cached model/photo usage alongside local uploaded, thumbnail, and cleanup queue usage.
 */
systemMaintenanceRouter.get('/stats/storage', async (_req, res) => {
  try {
    const result = await getStorageUsageStats();
    res.json(result);
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to compute storage usage stats') });
  }
});

/**
 * GET /api/stats/library-usage
 * Returns usage counts, favorites, Random Roll scores/odds, and rankings
 * across all characters, installed base models, and installed LoRAs by type.
 */
systemMaintenanceRouter.get('/stats/library-usage', (_req, res) => {
  try {
    res.json(getLibraryUsageStats());
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to compute library usage stats') });
  }
});

/**
 * GET /api/system/readiness
 * Returns lightweight First-Run & Generation Readiness diagnostics for ComfyUI, Krea 2 nodes, and default weights.
 */
systemMaintenanceRouter.get('/system/readiness', async (_req, res) => {
  try {
    const result = await getGenerationReadiness();
    res.json(result);
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to check generation readiness') });
  }
});

/**
 * PATCH /api/system/readiness/default-unet
 * Updates Node #30_10 (or fallback loader) on the default workflow to the chosen UNET filename.
 */
systemMaintenanceRouter.patch('/system/readiness/default-unet', async (req, res) => {
  try {
    const unetName = String(req.body?.unetName ?? '').trim();
    const result = await setDefaultWorkflowUnet(unetName);
    res.json(result);
  } catch (err: unknown) {
    res.status(400).json({ error: getErrorMessage(err, 'Failed to update default workflow UNET') });
  }
});

/**
 * GET /api/system/civitai-profile
 * Returns the authenticated Civitai user's profile (identity, badges, bio, links, stats)
 * alongside local Couchy Civitai integration counts.
 */
systemMaintenanceRouter.get('/system/civitai-profile', async (req, res) => {
  try {
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const profile = await getCivitaiUserProfile({ forceRefresh });
    res.json(profile);
  } catch (err: unknown) {
    res.status(500).json({ error: getErrorMessage(err, 'Failed to load Civitai profile') });
  }
});
