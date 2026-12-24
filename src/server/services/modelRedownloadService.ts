/**
 * Public entry point for discovering missing models, queuing redownloads,
 * and canceling active/queued download jobs.
 */
export {
  listMissingRedownloadCandidates,
  type MissingRedownloadCandidate,
} from './models/modelRedownloadCandidates.ts';
export {
  cancelAllActiveAndQueuedDownloads,
  cancelDownloadJob,
  ensureRedownloadQueueRunning,
  startRedownloadMissingModels,
} from './models/modelRedownloadQueue.ts';
