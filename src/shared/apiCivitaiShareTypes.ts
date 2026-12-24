export type CivitaiDomain = 'civitai.com' | 'civitai.red';

export type CivitaiShareUploadMode = 'original_png' | 'jpeg_exif';

export type CivitaiPostStatus = 'draft' | 'scheduled' | 'published';
export type CivitaiPostPublishMode = 'draft' | 'publish' | 'schedule';

export type CivitaiShareFilterMode =
  | ''
  | 'shared'
  | 'draft'
  | 'scheduled'
  | 'published'
  | 'has_activity'
  | 'unseen_activity';

export interface CivitaiAccountPostAlertItem {
  civitaiPostId: number;
  publishedUrl: string;
  thumbnailUrl: string | null;
  reactionCount: number;
  commentCount: number;
  newReactionCount: number;
  newCommentCount: number;
}

export interface CivitaiActivityAlertSummary {
  imageCount: number;
  localImageCount: number;
  singleImageId: number | null;
  singlePostUrl: string | null;
  singleAccountPostId: number | null;
  reactionCount: number;
  commentCount: number;
  newReactionCount: number;
  newCommentCount: number;
  accountPosts: CivitaiAccountPostAlertItem[];
}

export interface CivitaiUnseenActivityItem {
  imageId: number | null;
  civitaiPostId?: number;
  publishedUrl?: string | null;
  thumbnailUrl?: string | null;
  source?: 'local_share' | 'account_post';
  reactionCount: number;
  commentCount: number;
  newReactionCount?: number;
  newCommentCount?: number;
  hasUnseenActivity: boolean;
}

export interface CivitaiReactionBreakdown {
  heartCount: number;
  likeCount: number;
  laughCount: number;
  cryCount: number;
}

export interface CivitaiPostImageStats {
  civitaiImageId: number;
  index: number;
  localImageId: number | null;
  url: string;
  heartCount: number;
  likeCount: number;
  laughCount: number;
  cryCount: number;
  commentCount: number;
  nsfwLevel?: number | null;
}

export interface CivitaiCommentRecord {
  id: number;
  targetType: 'image' | 'post' | 'model';
  civitaiPostId: number;
  civitaiImageId: number | null;
  localImageId: number | null;
  localFilename?: string | null;
  localThumbnailUrl?: string | null;
  civitaiUrl: string;
  authorUsername: string;
  authorAvatarUrl: string | null;
  content: string;
  createdAt: string | null;
  reactionCount: number;
  heartCount: number;
  parentCommentId: number | null;
  depth: number;
  isPinned?: boolean;
}

export interface CivitaiShareSummary {
  status: CivitaiPostStatus;
  totalDrafts: number;
  publishedCount: number;
  scheduledAt?: string | null;
  reactionCount: number;
  reactionBreakdown?: CivitaiReactionBreakdown;
  commentCount: number;
  hasActivity: boolean;
  hasUnseenActivity: boolean;
  primaryUrl: string;
  nsfwLevel?: number | null;
}

export interface CivitaiDraftRecord {
  id: number;
  civitaiPostId: number;
  draftUrl: string;
  title: string;
  uploadMode: CivitaiShareUploadMode;
  modelVersionId: number | null;
  status: CivitaiPostStatus;
  scheduledAt?: string | null;
  civitaiImageId: number | null;
  publishedUrl: string | null;
  nsfwLevel?: number | null;
  reactionCount: number;
  reactionBreakdown: CivitaiReactionBreakdown;
  commentCount: number;
  seenReactionCount: number;
  seenCommentCount: number;
  hasUnseenActivity: boolean;
  statsSyncedAt: string | null;
  commentsSyncedAt: string | null;
  postImages: CivitaiPostImageStats[];
  comments: CivitaiCommentRecord[];
  createdAt: string;
}

export interface CivitaiModelVersionCandidate {
  modelVersionId: number;
  label: string;
  modelName: string;
  modelType: string;
  civitaiId: string | null;
  domain: CivitaiDomain;
  source: 'lora' | 'checkpoint';
}

export interface CivitaiShareLinkedCharacter {
  id: number;
  name: string;
  status: 'confirmed' | 'suggested';
  allowCivitaiShare: boolean;
}

export type CivitaiStackExclusionReason =
  | 'standalone_upscale'
  | 'uploaded_reference'
  | 'missing_or_rejected'
  | 'missing_native_metadata'
  | 'character_restricted'
  | 'uncharacterized_disabled';

export interface CivitaiShareStackItem {
  imageId: number;
  stepOrder: number;
  filename: string;
  thumbnailUrl: string;
  width: number;
  height: number;
  fileSizeBytes: number;
  format: string;
  isFavorite: boolean;
  isPoster: boolean;
  prefilledTitle: string;
  prefilledDescription: string;
  tags: string[];
  recommendedDomain: CivitaiDomain;
  recommendedModelVersionId: number | null;
  candidateModelVersions: CivitaiModelVersionCandidate[];
  embeddedResourceNames: string[];
}

export interface CivitaiShareExcludedItem {
  imageId: number;
  stepOrder: number;
  filename: string;
  reasonCode: CivitaiStackExclusionReason;
  reason: string;
}

export interface CivitaiShareStackEligibility {
  seriesId: number;
  eligible: boolean;
  exceedsLimit: boolean;
  disabledReason: string | null;
  totalMembers: number;
  eligibleCount: number;
  posterImageId: number | null;
  representativeImageId: number | null;
  prefilledTitle: string;
  prefilledDescription: string;
  prefilledTags: string[];
  recommendedModelVersionId: number | null;
  recommendedDomain: CivitaiDomain;
  candidateModelVersions: CivitaiModelVersionCandidate[];
  embeddedResourceNames: string[];
  eligibleItems: CivitaiShareStackItem[];
  excludedItems: CivitaiShareExcludedItem[];
}

export interface CivitaiShareEligibilityResponse {
  eligible: boolean;
  hasCivitaiKey: boolean;
  reasons: string[];
  hasNativeMetadata: boolean;
  isStandaloneUpscale: boolean;
  sourceOriginalImageId: number | null;
  fileSizeBytes: number;
  width: number;
  height: number;
  format: string;
  linkedCharacters: CivitaiShareLinkedCharacter[];
  allowUncharacterizedSetting: boolean;
  prefilledTitle: string;
  prefilledDescription: string;
  prefilledTags: string[];
  recommendedModelVersionId: number | null;
  recommendedDomain: CivitaiDomain;
  candidateModelVersions: CivitaiModelVersionCandidate[];
  embeddedResourceNames: string[];
  existingDrafts: CivitaiDraftRecord[];
  stack?: CivitaiShareStackEligibility | null;
}

export type CivitaiShareScope = 'single' | 'stack' | 'custom';

export interface CivitaiShareBatchCheckItem {
  imageId: number;
  filename: string;
  thumbnailUrl: string;
  width: number;
  height: number;
  eligible: boolean;
  reason: string | null;
  prefilledTitle: string;
  prefilledDescription: string;
  tags: string[];
  recommendedModelVersionId: number | null;
  recommendedDomain: CivitaiDomain;
  candidateModelVersions: CivitaiModelVersionCandidate[];
  embeddedResourceNames: string[];
  existingPostStatus: 'published' | 'scheduled' | 'draft' | null;
}

export interface CivitaiShareBatchCheckResponse {
  items: CivitaiShareBatchCheckItem[];
}

export interface CivitaiShareDraftRequest {
  title?: string;
  detail?: string;
  tags?: string[];
  modelVersionId?: number | null;
  targetDomain?: CivitaiDomain;
  uploadMode?: CivitaiShareUploadMode;
  shareScope?: CivitaiShareScope;
  selectedImageIds?: number[];
  publishMode?: CivitaiPostPublishMode;
  scheduledAt?: string | null;
}

export interface CivitaiShareDraftResponse {
  ok: boolean;
  shareScope?: CivitaiShareScope;
  publishMode?: CivitaiPostPublishMode;
  postId: number;
  domain: CivitaiDomain;
  draftUrl: string;
  publishedUrl?: string | null;
  scheduledAt?: string | null;
  publishWarning?: string | null;
  publishFailed?: boolean;
  uploadMode: CivitaiShareUploadMode;
  uploadedCount?: number;
  jpegFallbackCount?: number;
  processingImageIds: number[];
  draft: CivitaiDraftRecord;
}

export interface CivitaiPostPublishRequest {
  action: 'publish' | 'schedule';
  scheduledAt?: string | null;
}

export interface CivitaiPostPublishResponse {
  ok: boolean;
  postId: number;
  status: 'published' | 'scheduled';
  publishedAt: string;
  scheduledAt: string | null;
  publishedUrl: string | null;
  draftUrl: string;
  draft: CivitaiDraftRecord | null;
}

export interface CivitaiPostEditTag {
  id: number;
  name: string;
}

export interface CivitaiPostEditImage {
  id: number;
  url: string;
  name: string | null;
  width: number | null;
  height: number | null;
  index: number;
  ingestion: string | null;
  blockedFor: string | null;
  nsfwLevel: number | null;
  localImageId: number | null;
}

export interface CivitaiPostEditDetailsResponse {
  postId: number;
  domain: CivitaiDomain;
  status: CivitaiPostStatus;
  title: string;
  detail: string;
  publishedAt: string | null;
  modelVersionId: number | null;
  nsfwLevel: number | null;
  editUrl: string;
  viewUrl: string;
  tags: CivitaiPostEditTag[];
  images: CivitaiPostEditImage[];
  maxImages: number;
}

export type CivitaiPostEditOrderEntry =
  | { kind: 'remote'; remoteImageId: number }
  | { kind: 'local'; localImageId: number };

export interface CivitaiPostEditSaveRequest {
  title?: string;
  detail?: string;
  addTags?: string[];
  removeTagIds?: number[];
  removeRemoteImageIds?: number[];
  addLocalImageIds?: number[];
  finalImageOrder?: CivitaiPostEditOrderEntry[];
}

export interface CivitaiPostEditSaveResponse {
  ok: boolean;
  post: CivitaiPostEditDetailsResponse;
  addedCount: number;
  removedCount: number;
  reordered: boolean;
  tagsAdded: number;
  tagsRemoved: number;
  jpegFallbackCount: number;
  warnings: string[];
}

export interface CivitaiPostDeleteResponse {
  ok: boolean;
  postId: number;
  removedLocalRows: number;
  alreadyDeletedRemotely: boolean;
}
