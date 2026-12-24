/**
 * Public facade for WD14 ONNX visual tagging runtime, inference, and background indexing queue.
 */
export {
  isTaggerModelDownloaded,
  getTaggerSettings,
  ensureTaggerModelDownloaded,
} from './tagger/wd14ModelRuntime.ts';
export {
  type Wd14ExposureCues,
  detectExposureCuesWithWd14,
  interrogateImageBufferWithWd14,
  tagSingleImageById,
  removeVisualTagFromImage,
  getVisualTagsForContentHash,
} from './tagger/wd14InferenceService.ts';
export {
  startVisualTaggerQueue,
  updateVisualTaggerConfig,
  controlVisualTaggerQueue,
  getVisualTaggerStatus,
} from './tagger/wd14QueueService.ts';
