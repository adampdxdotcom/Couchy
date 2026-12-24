import fs from 'fs';
import path from 'path';
import { db } from '../../db.ts';
import { appConfig } from '../../config.ts';
import { logger } from '../../logger.ts';
import {
  MODEL_TYPE_TO_DEFAULT_SUBFOLDER,
  SUBFOLDER_TO_MODEL_TYPE,
} from '../modelDownloadPaths.ts';
import {
  abortActiveDownloadStream,
  abortAllActiveDownloadStreams,
  clearDownloadJobPending,
  executeDownloadJob,
  isDownloadJobActive,
  markDownloadJobPending,
  type ExecuteDownloadJobParams,
  type ScheduledDownloadPayload,
} from '../modelManagerService.ts';
import type { DownloadJobRow } from '../downloadSchedulerService.ts';
import {
  fileExistsWithSize,
  listMissingRedownloadCandidates,
  type MissingRedownloadCandidate,
} from './modelRedownloadCandidates.ts';
import type { ComfyModelSubfolder, LoraCategory, ModelType } from '../../../shared/types.ts';

interface QueuedRedownloadTask {
  jobId: number;
  execParams: ExecuteDownloadJobParams;
}

const redownloadQueue: QueuedRedownloadTask[] = [];
let isProcessingRedownloadQueue = false;

async function drainRedownloadQueue(): Promise<void> {
  if (isProcessingRedownloadQueue) return;
  isProcessingRedownloadQueue = true;
  try {
    while (redownloadQueue.length > 0) {
      // Shift from the front (which holds the highest jobId / top-of-list row)
      const next = redownloadQueue.shift();
      if (!next) break;

      const claim = db
        .prepare(
          `UPDATE download_jobs
           SET status = 'downloading', error_message = NULL
           WHERE id = ? AND status IN ('queued', 'downloading')`
        )
        .run(next.jobId);
      if (claim.changes === 0) {
        clearDownloadJobPending(next.jobId);
        continue;
      }

      try {
        await executeDownloadJob(next.jobId, next.execParams);
      } catch (err) {
        clearDownloadJobPending(next.jobId);
        logger.warn(
          'Downloader',
          `Sequential redownload job #${next.jobId} (${next.execParams.safeFilename}) failed`,
          err
        );
      }
    }
  } finally {
    isProcessingRedownloadQueue = false;
  }
}

/**
 * Inserts a `queued` job into `download_jobs` and places it at the front of the sequential
 * worker queue so the highest-ID job (visible at the very top of the UI list) downloads first.
 */
function createQueuedRedownloadTask(candidate: MissingRedownloadCandidate): {
  job: DownloadJobRow | undefined;
  task: QueuedRedownloadTask;
} {
  const safeSubfolder = (candidate.subfolder ||
    MODEL_TYPE_TO_DEFAULT_SUBFOLDER[candidate.modelType] ||
    'loras') as ComfyModelSubfolder;
  const effectiveModelType: ModelType =
    SUBFOLDER_TO_MODEL_TYPE[safeSubfolder] || candidate.modelType;

  const targetDir = path.resolve(path.join(appConfig.downloadsDir, safeSubfolder));
  fs.mkdirSync(targetDir, { recursive: true });
  const destinationPath = path.join(targetDir, candidate.filename);

  const payloadJson = JSON.stringify({
    subfolder: safeSubfolder,
    allowOverwrite: true,
    hfRepoId: candidate.hfRepoId || null,
    civitaiMeta: candidate.civitaiMeta || null,
    loraCategory: candidate.loraCategory || null,
    characterAutomation: null,
    mentionAutomation: null,
    retryCount: 0,
  } satisfies ScheduledDownloadPayload);

  // Remove any older duplicate queued/failed redownload rows for the exact same destination path
  // so the download history list doesn't get flooded with duplicate entries on retry
  db.prepare(
    `DELETE FROM download_jobs
     WHERE LOWER(destination_path) = LOWER(?)
       AND status IN ('queued', 'downloading')
       AND bytes_downloaded = 0`
  ).run(destinationPath);

  const info = db
    .prepare(
      `INSERT INTO download_jobs
        (provider, model_name, model_type, source_url, destination_path, expected_hash, status, scheduled_for, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, 'queued', NULL, ?)`
    )
    .run(
      candidate.provider,
      candidate.modelName,
      effectiveModelType,
      candidate.sourceUrl,
      destinationPath,
      candidate.expectedHash || null,
      payloadJson
    );
  const jobId = Number(info.lastInsertRowid);
  const job = db.prepare('SELECT * FROM download_jobs WHERE id = ?').get(jobId) as
    | DownloadJobRow
    | undefined;

  return {
    job,
    task: {
      jobId,
      execParams: {
        provider: candidate.provider,
        modelName: candidate.modelName,
        safeFilename: candidate.filename,
        effectiveModelType,
        destinationPath,
        sourceUrl: candidate.sourceUrl,
        expectedHash: candidate.expectedHash || null,
        hfRepoId: candidate.hfRepoId || null,
        civitaiMeta: candidate.civitaiMeta || null,
        loraCategory: candidate.loraCategory || null,
        characterAutomation: null,
        mentionAutomation: null,
      },
    },
  };
}

/**
 * Recovers any stuck `downloading` (0 bytes) or `queued` jobs that are not currently in the
 * in-memory worker queue (e.g. after server restart or interrupted redownload).
 */
function adoptStuckOrOrphanedJobs(): number {
  const inMemoryIds = new Set(redownloadQueue.map((t) => t.jobId));
  const stuckRows = db
    .prepare(
      `SELECT * FROM download_jobs
       WHERE status IN ('queued', 'downloading')
         AND provider IN ('civitai', 'huggingface')
       ORDER BY id DESC`
    )
    .all() as DownloadJobRow[];

  let adoptedCount = 0;
  for (const row of stuckRows) {
    const jobId = Number(row.id);
    if (inMemoryIds.has(jobId) || isDownloadJobActive(jobId)) continue;
    // If a job is actively streaming right now (bytes_downloaded > 0 while queue is running), leave it alone
    if (
      isProcessingRedownloadQueue &&
      row.status === 'downloading' &&
      Number(row.bytes_downloaded) > 0
    ) {
      continue;
    }

    const destPath = String(row.destination_path || '');
    const safeFilename = path.basename(destPath);
    if (!safeFilename) continue;

    if (fileExistsWithSize(destPath)) {
      db.prepare(
        `UPDATE download_jobs SET status = 'completed', completed_at = datetime('now') WHERE id = ?`
      ).run(jobId);
      continue;
    }

    let payload: Partial<ScheduledDownloadPayload> | null = null;
    if (row.payload_json) {
      try {
        payload = JSON.parse(row.payload_json) as Partial<ScheduledDownloadPayload>;
      } catch {
        payload = null;
      }
    }

    db.prepare(`UPDATE download_jobs SET status = 'queued' WHERE id = ?`).run(jobId);
    markDownloadJobPending(jobId);

    redownloadQueue.push({
      jobId,
      execParams: {
        provider: row.provider,
        modelName: row.model_name || safeFilename,
        safeFilename,
        effectiveModelType: (row.model_type || 'lora') as ModelType,
        destinationPath: destPath,
        sourceUrl: String(row.source_url || ''),
        expectedHash: row.expected_hash || null,
        hfRepoId: payload?.hfRepoId || null,
        civitaiMeta: payload?.civitaiMeta || null,
        loraCategory: (payload?.loraCategory as LoraCategory) || null,
        characterAutomation: null,
        mentionAutomation: null,
      },
    });
    adoptedCount += 1;
  }

  return adoptedCount;
}

/**
 * Queues redownloads for all missing Civitai and Hugging Face models (or a single job/model).
 * Tasks are ordered newest-ID first so the user immediately sees the top item in the UI
 * transition from `queued` -> `downloading` with live percentage progress.
 */
export function startRedownloadMissingModels(options?: {
  onlyJobId?: number | null;
  onlyFilename?: string | null;
  includeHidden?: boolean;
}): {
  queuedCount: number;
  jobs: DownloadJobRow[];
} {
  // First adopt any stuck 0% jobs already sitting in `download_jobs`
  const adoptedCount =
    !options?.onlyJobId && !options?.onlyFilename ? adoptStuckOrOrphanedJobs() : 0;

  let candidates = listMissingRedownloadCandidates({
    includeHidden: Boolean(options?.includeHidden),
  });

  if (options?.onlyJobId) {
    const targetJob = db
      .prepare('SELECT * FROM download_jobs WHERE id = ?')
      .get(options.onlyJobId) as DownloadJobRow | undefined;
    const targetFname = targetJob
      ? path.basename(String(targetJob.destination_path || '')).toLowerCase()
      : '';
    candidates = candidates.filter(
      (c) => c.lastJobId === options.onlyJobId || (targetFname && c.key === targetFname)
    );
  } else if (options?.onlyFilename) {
    const targetKey = path.basename(options.onlyFilename.trim()).toLowerCase();
    candidates = candidates.filter((c) => c.key === targetKey);
  }

  const createdJobs: DownloadJobRow[] = [];
  const createdTasks: QueuedRedownloadTask[] = [];
  for (const candidate of candidates) {
    const { job, task } = createQueuedRedownloadTask(candidate);
    if (job) createdJobs.push(job);
    createdTasks.push(task);
  }

  // Reverse createdTasks so the highest jobId (top of `ORDER BY id DESC` in the UI) runs FIRST
  createdTasks.reverse();
  redownloadQueue.unshift(...createdTasks);

  setImmediate(() => {
    drainRedownloadQueue().catch(() => {});
  });

  return {
    queuedCount: createdJobs.length + adoptedCount,
    jobs: createdJobs,
  };
}

/**
 * Automatically resumes any orphaned `queued` or 0-byte `downloading` jobs on server boot or poll.
 */
export function ensureRedownloadQueueRunning(): void {
  if (isProcessingRedownloadQueue) return;
  const adopted = adoptStuckOrOrphanedJobs();
  if (adopted > 0 || redownloadQueue.length > 0) {
    setImmediate(() => {
      drainRedownloadQueue().catch(() => {});
    });
  }
}

function cleanupPartFilesForJob(destinationPath: string | null | undefined, jobId: number): void {
  if (!destinationPath) return;
  for (const candidate of [`${destinationPath}.part.${jobId}`, `${destinationPath}.part`]) {
    if (fs.existsSync(candidate)) {
      try {
        fs.unlinkSync(candidate);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Cancels an active (`downloading`), waiting (`queued`), or `scheduled` download job,
 * aborting any active network stream, removing any partial `.part` file, and deleting the job row.
 */
export function cancelDownloadJob(jobId: number): { ok: true; deletedId: number } {
  const job = db
    .prepare('SELECT id, status, destination_path FROM download_jobs WHERE id = ?')
    .get(jobId) as { id: number; status: string; destination_path: string | null } | undefined;
  if (!job) {
    throw new Error('Download job not found.');
  }
  if (!['downloading', 'queued', 'scheduled'].includes(job.status)) {
    throw new Error(`Cannot cancel a download with status "${job.status}".`);
  }

  // Remove from sequential queue if waiting
  for (let i = redownloadQueue.length - 1; i >= 0; i -= 1) {
    if (redownloadQueue[i].jobId === jobId) {
      redownloadQueue.splice(i, 1);
    }
  }

  // Abort active stream if currently downloading
  abortActiveDownloadStream(jobId);
  cleanupPartFilesForJob(job.destination_path, jobId);

  db.prepare(`DELETE FROM download_jobs WHERE id = ?`).run(jobId);
  return { ok: true, deletedId: jobId };
}

/**
 * Cancels all currently active (`downloading`) and waiting (`queued`) download jobs.
 */
export function cancelAllActiveAndQueuedDownloads(): { ok: true; cancelledCount: number } {
  redownloadQueue.length = 0;

  const activeOrQueuedRows = db
    .prepare(
      `SELECT id, destination_path FROM download_jobs WHERE status IN ('downloading', 'queued')`
    )
    .all() as Array<{ id: number; destination_path: string | null }>;

  abortAllActiveDownloadStreams();

  for (const row of activeOrQueuedRows) {
    abortActiveDownloadStream(row.id);
    cleanupPartFilesForJob(row.destination_path, row.id);
  }

  const info = db
    .prepare(`DELETE FROM download_jobs WHERE status IN ('downloading', 'queued')`)
    .run();

  return { ok: true, cancelledCount: Number(info.changes || activeOrQueuedRows.length) };
}
