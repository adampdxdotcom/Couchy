/**
 * Public facade for image series (stack) attachment, generation sync, exclusive favorites,
 * and gallery/inspector series projections.
 */
export { parseChatSnapshot } from './series/seriesHelpers.ts';
export {
  attachGeneratedImageToSeries,
  setExclusiveSeriesFavorite,
} from './series/seriesAttachmentService.ts';
export {
  attachGenerationItemOutputToSeries,
  preserveFailedGenerationConversation,
  attachUpscaledImageToSeries,
} from './series/seriesGenerationSyncService.ts';
export {
  enrichSingleImageWithSeries,
  collapseSeriesInGalleryPool,
} from './series/seriesQueryService.ts';
