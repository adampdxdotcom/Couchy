/**
 * Backward-compatible facade for gallery image hydration, filtered/paginated querying,
 * and LoRA Explorer catalog aggregation. Implementation lives in `./gallery/`.
 */
export { hydrateImageRecords } from './gallery/galleryImageHydrator.ts';
export {
  queryGalleryImagesPage,
  queryGalleryImages,
  type GalleryQueryPageParams,
  type GalleryQueryPageResult,
} from './gallery/galleryPageQuery.ts';
export { listLoraExplorerItems } from './gallery/loraExplorerCatalogService.ts';
