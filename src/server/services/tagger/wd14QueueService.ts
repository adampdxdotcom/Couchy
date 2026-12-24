import { db } from '../../db.ts';
import { setBoolSetting, setSetting } from '../settingsService.ts';
import {
  ensureTaggerModelDownloaded,
  getTaggerModelDir,
  getTaggerRuntimeSnapshot,
  getTaggerSettings,
  isTaggerModelDownloaded,
  resetOrtSession,
} from './wd14ModelRuntime.ts';
import { tagSingleImageById } from './wd14InferenceService.ts';
import type { VisualTaggerStatus } from '../../../shared/types.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';

let isScanning = false;
let isPaused = false;
let lastError: string | null = null;

/**
 * Background worker loop that processes unindexed images non-blockingly.
 */
export async function startVisualTaggerQueue(): Promise<void> {
  if (isScanning) return;

  const settings = getTaggerSettings();
  if (!settings.enabled) return;

  isScanning = true;
  isPaused = false;
  lastError = null;

  try {
    if (!isTaggerModelDownloaded()) {
      const ok = await ensureTaggerModelDownloaded();
      if (!ok) {
        isScanning = false;
        return;
      }
    }

    while (true) {
      const currentSettings = getTaggerSettings();
      if (!currentSettings.enabled || isPaused) {
        break;
      }

      const nextRow = db
        .prepare(
          'SELECT id FROM images WHERE visual_tags_scanned_at IS NULL AND is_missing = 0 ORDER BY id DESC LIMIT 1'
        )
        .get() as { id: number } | undefined;

      if (!nextRow) {
        break;
      }

      try {
        await tagSingleImageById(nextRow.id);
      } catch (err: unknown) {
        lastError = getErrorMessage(err, `Error tagging image #${nextRow.id}`);
        // Mark scanned so one corrupt image never blocks the entire queue
        db.prepare("UPDATE images SET visual_tags_scanned_at = datetime('now') WHERE id = ?").run(
          nextRow.id
        );
      }

      // Yield briefly to keep Express API and SQLite responsive
      await new Promise((r) => setTimeout(r, 25));
    }
  } finally {
    isScanning = false;
  }
}

/**
 * Updates tagger configuration and starts or stops the background queue accordingly.
 */
export function updateVisualTaggerConfig(params: {
  enabled?: boolean;
  threshold?: number;
  device?: 'cpu' | 'gpu';
}): VisualTaggerStatus {
  if (params.enabled !== undefined) {
    setBoolSetting('visual_tagger_enabled', Boolean(params.enabled), 'true_false');
    if (params.enabled) {
      isPaused = false;
      setTimeout(() => {
        startVisualTaggerQueue().catch(() => {});
      }, 10);
    } else {
      isPaused = true;
    }
  }

  if (params.threshold !== undefined && !Number.isNaN(Number(params.threshold))) {
    const clamped = Math.max(0.1, Math.min(0.95, Number(params.threshold)));
    setSetting('visual_tagger_threshold', String(clamped));
  }

  if (params.device === 'cpu' || params.device === 'gpu') {
    setSetting('visual_tagger_device', params.device);
    resetOrtSession();
  }

  return getVisualTaggerStatus();
}

/**
 * Pauses or resumes the background visual tagger queue, or resets scanned timestamps for a full rescan.
 */
export function controlVisualTaggerQueue(
  action: 'pause' | 'resume' | 'scan_unindexed' | 'rescan_all'
): VisualTaggerStatus {
  if (action === 'pause') {
    isPaused = true;
  } else if (action === 'resume' || action === 'scan_unindexed') {
    isPaused = false;
    setTimeout(() => {
      startVisualTaggerQueue().catch(() => {});
    }, 10);
  } else if (action === 'rescan_all') {
    db.prepare('UPDATE images SET visual_tags_scanned_at = NULL').run();
    isPaused = false;
    setTimeout(() => {
      startVisualTaggerQueue().catch(() => {});
    }, 10);
  }
  return getVisualTaggerStatus();
}

/**
 * Returns live status and counts for the System settings UI.
 */
export function getVisualTaggerStatus(): VisualTaggerStatus {
  const settings = getTaggerSettings();
  const runtime = getTaggerRuntimeSnapshot();
  const totalImagesCount = (
    db.prepare('SELECT COUNT(*) as c FROM images WHERE is_missing = 0').get() as { c: number }
  ).c;
  const scannedCount = (
    db
      .prepare(
        'SELECT COUNT(*) as c FROM images WHERE is_missing = 0 AND visual_tags_scanned_at IS NOT NULL'
      )
      .get() as { c: number }
  ).c;
  const totalVisualTagsCount = (
    db.prepare('SELECT COUNT(*) as c FROM image_visual_tags').get() as { c: number }
  ).c;

  const progressPct =
    runtime.totalDownloadBytes > 0
      ? Math.min(100, Math.round((runtime.downloadedBytes / runtime.totalDownloadBytes) * 100))
      : 0;

  return {
    enabled: settings.enabled,
    threshold: settings.threshold,
    device: settings.device,
    activeProvider: runtime.activeProvider,
    localModelsDir: getTaggerModelDir(),
    modelDownloaded: isTaggerModelDownloaded(),
    isDownloading: runtime.isDownloading,
    downloadProgressPercent: progressPct,
    downloadedBytes: runtime.downloadedBytes,
    totalDownloadBytes: runtime.totalDownloadBytes,
    downloadError: runtime.downloadError,
    isScanning,
    isPaused,
    scannedCount,
    totalImagesCount,
    pendingCount: Math.max(0, totalImagesCount - scannedCount),
    totalVisualTagsCount,
    lastError,
  };
}
