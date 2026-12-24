import { db } from '../db.ts';
import { logger } from '../logger.ts';
import { syncModelInventory } from './modelInventoryService.ts';
import {
  createOrLinkCharacterForDownloadedLora,
  resolveConfirmedComfyLoraPath,
  type PendingLoraTaskRow,
} from './characters/characterLoraLinker.ts';
import { dispatchHeadshotGeneration } from './characters/characterHeadshotDispatcher.ts';
import type { CharacterDownloadAutomation } from '../../shared/types.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';

const WATCHER_INTERVAL_MS = 15_000;
let watcherTimer: ReturnType<typeof setInterval> | null = null;
let initialWatcherTimeout: ReturnType<typeof setTimeout> | null = null;
let isProcessingTasks = false;

/**
 * Checks awaiting headshot tasks against ComfyUI and submits any whose LoRA is confirmed copied.
 */
export async function processPendingLoraHeadshotTasks(): Promise<void> {
  if (isProcessingTasks) return;
  const awaitingCount = (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM pending_lora_character_tasks WHERE status = 'awaiting_comfy'`
      )
      .get() as { c: number }
  ).c;
  if (awaitingCount === 0) return;

  isProcessingTasks = true;
  try {
    await syncModelInventory();
    const awaiting = db
      .prepare(
        `SELECT * FROM pending_lora_character_tasks
         WHERE status = 'awaiting_comfy'
         ORDER BY id ASC`
      )
      .all() as PendingLoraTaskRow[];

    for (const task of awaiting) {
      const comfyLoraPath = await resolveConfirmedComfyLoraPath(task.lora_filename);
      if (!comfyLoraPath) continue;

      const claim = db
        .prepare(
          `UPDATE pending_lora_character_tasks
           SET status = 'submitting', updated_at = datetime('now')
           WHERE id = ? AND status = 'awaiting_comfy'`
        )
        .run(task.id);
      if (claim.changes !== 1) continue;

      try {
        await dispatchHeadshotGeneration(task, comfyLoraPath);
      } catch (err: unknown) {
        const msg = getErrorMessage(err, 'Failed to submit headshot generation');
        db.prepare(
          `UPDATE pending_lora_character_tasks
           SET status = 'failed', error_message = ?, updated_at = datetime('now')
           WHERE id = ?`
        ).run(msg, task.id);
        logger.warn('CharAutomation', `Headshot dispatch failed for task #${task.id}: ${msg}`);
      }
    }
  } catch (err) {
    logger.warn('CharAutomation', 'Pending headshot watcher tick failed', err);
  } finally {
    isProcessingTasks = false;
  }
}

export interface QueueCharacterHeadshotResult {
  queued: boolean;
  taskId: number;
  status: string;
  error: string | null;
}

/**
 * Queues an automatic character headshot generation task via the ComfyUI headshot pipeline
 * and immediately attempts dispatch if the LoRA is already available in ComfyUI.
 */
export async function queueCharacterAutoHeadshot(params: {
  characterId: number;
  characterName: string;
  loraFilename: string;
  triggerWord?: string;
  recommendedWeight?: number | null;
  downloadJobId?: number | null;
}): Promise<QueueCharacterHeadshotResult> {
  const cleanFilename = params.loraFilename.trim();
  const cleanTrigger = (params.triggerWord || '').trim();
  const cleanName = params.characterName.trim() || cleanFilename;

  // Fall back to stored model weight if caller did not supply one explicitly
  let resolvedWeight = params.recommendedWeight ?? null;
  if (resolvedWeight === null) {
    const weightRow = db
      .prepare(
        `SELECT recommended_weight, default_model_strength
         FROM models
         WHERE LOWER(filename) = LOWER(?)
         LIMIT 1`
      )
      .get(cleanFilename) as
      | { recommended_weight: number | null; default_model_strength: number | null }
      | undefined;
    resolvedWeight = weightRow?.recommended_weight ?? weightRow?.default_model_strength ?? null;
  }

  const validJobId =
    params.downloadJobId && params.downloadJobId > 0
      ? (
          db.prepare('SELECT id FROM download_jobs WHERE id = ?').get(params.downloadJobId) as
            | { id: number }
            | undefined
        )?.id ?? null
      : null;

  const info = db
    .prepare(
      `INSERT INTO pending_lora_character_tasks
        (download_job_id, lora_filename, character_name, trigger_word, recommended_weight, generate_headshot, character_id, status)
       VALUES (?, ?, ?, ?, ?, 1, ?, 'awaiting_comfy')`
    )
    .run(
      validJobId,
      cleanFilename,
      cleanName,
      cleanTrigger,
      resolvedWeight,
      params.characterId
    );
  const taskId = Number(info.lastInsertRowid);

  await processPendingLoraHeadshotTasks();

  const updated = db
    .prepare('SELECT status, error_message FROM pending_lora_character_tasks WHERE id = ?')
    .get(taskId) as { status: string; error_message: string | null } | undefined;

  return {
    queued: true,
    taskId,
    status: updated?.status || 'awaiting_comfy',
    error: updated?.error_message ?? null,
  };
}

/**
 * Runs post-download character creation and queues Comfy-copy headshot automation if enabled.
 */
export async function handleDownloadedCharacterLoraAutomation(params: {
  downloadJobId: number;
  loraFilename: string;
  recommendedWeight?: number | null;
  automation?: CharacterDownloadAutomation | null;
}): Promise<void> {
  const auto = params.automation;
  if (!auto?.addCharacter) return;

  const characterId = createOrLinkCharacterForDownloadedLora({
    loraFilename: params.loraFilename,
    characterName: auto.characterName,
    triggerWord: auto.triggerWord || '',
  });

  logger.info(
    'CharAutomation',
    `Created/linked character #${characterId} ("${auto.characterName}") for downloaded LoRA "${params.loraFilename}"`
  );

  if (!auto.generateHeadshot) return;

  await queueCharacterAutoHeadshot({
    characterId,
    characterName: auto.characterName.trim() || params.loraFilename,
    loraFilename: params.loraFilename,
    triggerWord: auto.triggerWord || '',
    recommendedWeight: params.recommendedWeight ?? null,
    downloadJobId: params.downloadJobId,
  });
}

/**
 * Starts the periodic watcher that detects newly copied LoRAs in ComfyUI and triggers headshots.
 */
export function startLoraHeadshotWatcher(): ReturnType<typeof setInterval> {
  if (watcherTimer) return watcherTimer;
  // Recover any tasks interrupted mid-submission during a server restart
  db.prepare(
    `UPDATE pending_lora_character_tasks
     SET status = 'awaiting_comfy', updated_at = datetime('now')
     WHERE status = 'submitting'`
  ).run();

  initialWatcherTimeout = setTimeout(() => {
    initialWatcherTimeout = null;
    processPendingLoraHeadshotTasks().catch(() => {});
  }, 5000);

  watcherTimer = setInterval(() => {
    processPendingLoraHeadshotTasks().catch(() => {});
  }, WATCHER_INTERVAL_MS);

  return watcherTimer;
}

/**
 * Stops the LoRA headshot automation watcher during graceful shutdown.
 */
export function stopLoraHeadshotWatcher(): void {
  if (initialWatcherTimeout) {
    clearTimeout(initialWatcherTimeout);
    initialWatcherTimeout = null;
  }
  if (watcherTimer) {
    clearInterval(watcherTimer);
    watcherTimer = null;
  }
}
