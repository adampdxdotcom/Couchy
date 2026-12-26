import type { CivitaiDomain, CivitaiShareUploadMode } from './apiCivitaiShareTypes.ts';

/**
 * Shared types for Couchy's Batch Promote Model (Drip Scheduler) workflow.
 */

export interface CivitaiPromoteModelVersionOption {
  civitaiModelId: string;
  modelVersionId: number;
  modelName: string;
  versionName: string;
  baseModel: string | null;
  modelType: string;
  recommendedDomain: CivitaiDomain;
  localModelId: number | null;
  linkedCharacterName: string | null;
  unsharedHighRatedCount: number;
}

export interface CivitaiPromoteCandidateImage {
  imageId: number;
  filename: string;
  thumbnailUrl: string;
  rating: number;
  isShared: boolean;
  width: number;
  height: number;
  createdAt: string | null;
  eligible: boolean;
  exclusionReason: string | null;
  recommendedDomain: CivitaiDomain;
  tags: string[];
  linkedCharacterNames: string[];
}

export interface CivitaiPromotePoolResponse {
  hasCivitaiKey: boolean;
  models: CivitaiPromoteModelVersionOption[];
  selectedModelVersionId: number | null;
  candidates: CivitaiPromoteCandidateImage[];
  totalMatched: number;
  eligibleCount: number;
  excludedCount: number;
  /** 0 = Sunday .. 6 = Saturday */
  peakWeekdays: number[];
  peakWeekdayLabels: string[];
  /** Local YYYY-MM-DD day keys that already have a scheduled Civitai post or model. */
  occupiedDayKeys: string[];
}

export type CivitaiPromoteCadenceMode = 'interval' | 'weekdays';

export interface CivitaiPromotePlannedSlot {
  slotIndex: number;
  imageIds: number[];
  scheduledAt: string;
  localDayKey: string;
  title: string;
  detail: string;
  tags: string[];
  hasDateCollision: boolean;
}

export interface CivitaiPromoteBatchPostInput {
  slotIndex: number;
  imageIds: number[];
  scheduledAt: string;
  title: string;
  detail: string;
  tags: string[];
}

export interface CivitaiPromoteBatchStartRequest {
  modelVersionId: number;
  modelName: string;
  targetDomain: CivitaiDomain;
  uploadMode?: CivitaiShareUploadMode;
  posts: CivitaiPromoteBatchPostInput[];
}

export type CivitaiPromoteBatchPostStatus =
  | 'pending'
  | 'uploading'
  | 'scanning'
  | 'scheduled'
  | 'draft_fallback'
  | 'failed'
  | 'cancelled';

export interface CivitaiPromoteBatchPostProgress {
  slotIndex: number;
  scheduledAt: string;
  title: string;
  imageIds: number[];
  coverThumbnailUrl: string | null;
  status: CivitaiPromoteBatchPostStatus;
  postId: number | null;
  draftUrl: string | null;
  publishedUrl: string | null;
  warning: string | null;
  error: string | null;
}

export type CivitaiPromoteBatchJobStatus =
  | 'running'
  | 'completed'
  | 'completed_with_warnings'
  | 'cancelled'
  | 'failed';

export interface CivitaiPromoteBatchJob {
  jobId: string;
  modelVersionId: number;
  modelName: string;
  targetDomain: CivitaiDomain;
  status: CivitaiPromoteBatchJobStatus;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
  totalPosts: number;
  scheduledCount: number;
  draftFallbackCount: number;
  failedCount: number;
  cancelledCount: number;
  currentSlotIndex: number | null;
  posts: CivitaiPromoteBatchPostProgress[];
}

export interface CivitaiPromoteModalPreset {
  civitaiModelId?: string | null;
  modelVersionId?: number | null;
  modelName?: string | null;
  targetDomain?: CivitaiDomain | null;
  campaignTitle?: string | null;
  endsAt?: string | null;
  preferredWeekdays?: number[] | null;
}
