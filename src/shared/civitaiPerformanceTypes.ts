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
  publishedAt?: string | null;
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

export type CivitaiGrowthMetricKey =
  | 'leaderboard'
  | 'followers'
  | 'downloads'
  | 'generations'
  | 'totalModels';

export interface CivitaiGrowthLeaderboardOption {
  /** Composite key: `${domain}:${leaderboardId}` */
  key: string;
  domain: 'civitai.com' | 'civitai.red';
  leaderboardId: string;
  title: string;
  latestPosition: number;
  bestPosition: number;
  latestScore: number | null;
  latestCapturedAt: string;
  snapshotCount: number;
}

export interface CivitaiGrowthBucket {
  bucketKey: string;
  label: string;
  capturedAt: string;
  followersTotal: number | null;
  followersDelta: number | null;
  downloadsTotal: number | null;
  downloadsDelta: number | null;
  generationsTotal: number | null;
  generationsDelta: number | null;
  totalModelsTotal: number | null;
  totalModelsDelta: number | null;
  leaderboardPosition: number | null;
  /** Positive means rank improved (e.g. #25 -> #18 is +7). */
  leaderboardDelta: number | null;
}

export interface CivitaiGrowthModelReleaseMarker {
  civitaiId: string;
  name: string;
  publishedAt: string;
  bucketKey: string;
  previewUrl: string | null;
  civitaiUrl: string;
  downloadCount: number;
  linkedCharacterName: string | null;
}

export interface CivitaiGrowthModelOverlaySeries {
  civitaiId: string;
  name: string;
  publishedAt: string | null;
  previewUrl: string | null;
  downloadCount: number;
  points: Array<{
    bucketKey: string;
    downloadsTotal: number | null;
    downloadsDelta: number | null;
  }>;
}

export interface CivitaiGrowthAvailableModel {
  civitaiId: string;
  name: string;
  type: string;
  publishedAt: string | null;
  previewUrl: string | null;
  civitaiUrl: string;
  downloadCount: number;
  linkedCharacterName: string | null;
  snapshotCount: number;
}

export interface CivitaiCreatorGrowthResponse {
  hasCivitaiKey: boolean;
  username: string | null;
  period: CivitaiPerformancePeriod;
  syncedAt: string;
  firstTrackedAt: string | null;
  creatorSnapshotCount: number;
  leaderboardSnapshotCount: number;
  selectedLeaderboardKey: string | null;
  leaderboards: CivitaiGrowthLeaderboardOption[];
  summary: {
    followers: number | null;
    followersPeriodDelta: number | null;
    downloads: number | null;
    downloadsPeriodDelta: number | null;
    generations: number | null;
    generationsPeriodDelta: number | null;
    totalModels: number | null;
    totalModelsPeriodDelta: number | null;
    leaderboardPosition: number | null;
    /** Positive means improved rank over the active period. */
    leaderboardPeriodDelta: number | null;
    leaderboardTitle: string | null;
    leaderboardDomain: 'civitai.com' | 'civitai.red' | null;
  };
  buckets: CivitaiGrowthBucket[];
  releaseMarkers: CivitaiGrowthModelReleaseMarker[];
  modelOverlays: CivitaiGrowthModelOverlaySeries[];
  availableModels: CivitaiGrowthAvailableModel[];
}
