export type CivitaiArticleStatus = 'Draft' | 'Published' | 'Unpublished';

export interface CivitaiArticleStats {
  viewCount: number;
  reactionCount: number;
  commentCount: number;
  collectedCount: number;
  tippedAmountCount: number;
}

export interface CivitaiArticleSummary {
  id: number;
  title: string;
  status: CivitaiArticleStatus;
  coverImageUrl: string | null;
  publishedAt: string | null;
  updatedAt: string | null;
  url: string;
  editUrl: string;
  stats: CivitaiArticleStats;
}

export interface CivitaiArticleCoverImage {
  url: string;
  uuid: string | null;
  width: number | null;
  height: number | null;
}

export interface CivitaiArticleAttachment {
  id?: number;
  url: string;
  name: string;
  sizeKB: number;
}

export interface CivitaiArticleDetail {
  id: number;
  title: string;
  /** Editor-ready HTML with custom Civitai blocks wrapped as preserved placeholders */
  content: string;
  /** Map of placeholder block IDs -> original sanitized Civitai HTML for lossless round-trip */
  preservedBlocks: Record<string, string>;
  preservedBlockCount: number;
  /** Existing file attachments preserved during updates */
  attachments: CivitaiArticleAttachment[];
  status: CivitaiArticleStatus;
  nsfw: boolean;
  coverImage: CivitaiArticleCoverImage | null;
  tags: string[];
  publishedAt: string | null;
  url: string;
  editUrl: string;
  stats: CivitaiArticleStats;
}

export interface CivitaiArticlesListResponse {
  hasCivitaiKey: boolean;
  username: string | null;
  items: CivitaiArticleSummary[];
}

export interface CivitaiArticleUpsertRequest {
  /** Omit or pass null to create a new article; pass existing ID to update */
  id?: number | null;
  title: string;
  content: string;
  /** Preserved Civitai HTML block map returned by getCivitaiArticleDetail */
  preservedBlocks?: Record<string, string>;
  /** Existing article file attachments to retain untouched on update */
  attachments?: CivitaiArticleAttachment[];
  /** Existing publish timestamp preserved when saving edits to a published article */
  publishedAt?: string | null;
  tags?: string[];
  nsfw?: boolean;
  /** Optional local Couchy gallery image ID to upload as the cover image */
  coverImageId?: number | null;
  /** Existing Civitai cover image metadata preserved when editing without changing cover */
  existingCoverImage?: {
    url: string;
    uuid?: string | null;
    width?: number | null;
    height?: number | null;
  } | null;
  status: 'Draft' | 'Published';
}

export interface CivitaiArticleUpsertResponse {
  ok: true;
  id: number;
  status: 'Draft' | 'Published';
  url: string;
  editUrl: string;
}

export interface CivitaiArticleUploadImageResponse {
  ok: true;
  uuid: string;
  url: string;
  width: number;
  height: number;
}
