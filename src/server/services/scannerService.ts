/**
 * Public facade for Couchy's image scanner, metadata indexer, thumbnail cache,
 * and filesystem watcher modules under `./scanner/`.
 */

export type { IndexSingleResult } from './scanner/imageIndexer.ts';
export { indexSingleImageFile } from './scanner/imageIndexer.ts';

export { purgeCorruptZeroDimensionImages } from './scanner/corruptRecordCleanup.ts';

export {
  computeFileSha256,
  createUploadedInspirationFromImageId,
  ensureWebpThumbnail,
  indexUploadedInspirationImage,
  resolveImageDiskPath,
  runBackgroundThumbnailMigration,
  waitForBackgroundThumbnailMigration,
} from './scanner/scannerMediaUtils.ts';

export type { ThumbnailVerifyResult } from './scanner/thumbnailHealthService.ts';
export {
  isValidWebpThumbnail,
  isValidWebpThumbnailSync,
  startThumbnailHealthScheduler,
  stopThumbnailHealthScheduler,
  verifyAndRepairThumbnails,
} from './scanner/thumbnailHealthService.ts';

export {
  recomputeImageDependencyStatus,
  resolveAppearanceForCharacter,
} from './scanner/scannerPersistenceHelpers.ts';

export {
  backfillMissingImagePrompts,
  copyImageMetadataToDerivedImage,
} from './scanner/derivedMetadataService.ts';

export {
  getActiveScanStatus,
  runDirectoryScan,
  startFilesystemWatcher,
  stopFilesystemWatcher,
  waitForActiveDirectoryScan,
} from './scanner/directoryScanService.ts';
