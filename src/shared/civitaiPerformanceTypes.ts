export type CivitaiPerformancePeriod = 'day' | 'week' | 'month' | 'year';

export interface CivitaiUploadedModelVersionMetric {
  versionId: string;
  versionName: string;
  baseModel: string | null;
  civitaiUrl: string;
  downloadCount: number;
  thumbsUpCount: number;
  thumbsDownCount: number;
}

export interface CivitaiUploadedModelPerformanceItem {
  civitaiId: string;
  name: string;
  type: string;
  civitaiUrl: string;
  previewUrl: string | null;
  linkedCharacter: {
    id: number;
    name: string;
    portraitImageId: number | null;
    portraitThumbnailUrl: string | null;
  } | null;
  localModelIds: number[];
  stats: {
    downloadCount: number;
    thumbsUpCount: number;
    thumbsDownCount: number;
    collectedCount: number;
    commentCount: number;
    tippedAmountCount: number;
    generationCount: number;
    /** Separated reaction count across published sample/character posts on Civitai */
    photoReactionCount: number;
    photoCommentCount: number;
    publishedPostCount: number;
  };
  versions: CivitaiUploadedModelVersionMetric[];
  firstTrackedAt: string | null;
  lastCapturedAt: string | null;
  snapshotCount: number;
}

export interface CivitaiUploadedModelsPerformanceResponse {
  hasCivitaiKey: boolean;
  username: string | null;
  syncedAt: string;
  items: CivitaiUploadedModelPerformanceItem[];
}

export interface CivitaiModelHistoryBucket {
  bucketKey: string;
  label: string;
  capturedAt: string;
  downloadsTotal: number;
  downloadsDelta: number;
  thumbsUpTotal: number;
  thumbsUpDelta: number;
  photoReactionsTotal: number;
  photoReactionsDelta: number;
}

export interface CivitaiModelPerformanceHistoryResponse {
  civitaiModelId: string;
  period: CivitaiPerformancePeriod;
  firstTrackedAt: string | null;
  snapshotCount: number;
  buckets: CivitaiModelHistoryBucket[];
}
