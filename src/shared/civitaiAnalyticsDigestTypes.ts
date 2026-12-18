import type { CivitaiCreatorJourneyDigest } from './civitaiCreatorJourneyTypes.ts';
export * from './civitaiCreatorJourneyTypes.ts';

export type CivitaiDigestWindowDays = 7 | 30 | 90 | 365;

export interface CivitaiDigestVersionRow {
  versionId: string;
  versionName: string;
  baseModel: string | null;
  downloadsTotal: number;
  downloadsDelta: number;
  thumbsUpTotal: number;
  buzzCompWindow: number;
}

export interface CivitaiDigestModelRow {
  civitaiModelId: string;
  name: string;
  characterName: string | null;
  baseModel: string | null;
  /** Estimated age in days since first showcase or launch snapshot (null if predates tracking) */
  daysSincePublished?: number | null;
  snapshotCount: number;
  downloadsTotal: number;
  downloadsDelta: number;
  downloadsPerDay: number;
  thumbsUpTotal: number;
  thumbsUpDelta: number;
  collectedTotal: number;
  generationTotal: number;
  tippedBuzzTotal: number;
  photoReactionsTotal: number;
  photoReactionsDelta: number;
  /** Thumbs up divided by downloads (0..1+) */
  thumbsUpRate: number | null;
  /** Collections divided by downloads (0..1+) */
  collectRate: number | null;
  /** On-site generations divided by downloads (null when model has no on-site generation activity) */
  genPerDownload: number | null;
  buzzCompWindow: number;
  versions: CivitaiDigestVersionRow[];
}

export interface CivitaiDigestPostSummary {
  postId: number;
  title: string | null;
  domain: string;
  imageCount: number;
  isModelShowcase: boolean;
  publishedUrl: string;
  thumbnailUrl: string | null;
  postCreatedAt: string | null;
  reactionCount: number;
  reactionsPerImage: number;
  heartCount: number;
  likeCount: number;
  laughCount: number;
  cryCount: number;
  commentCount: number;
  reactionDeltaWindow: number;
  viewsAll: number | null;
  viewsWindow: number | null;
  /** Reactions divided by all-time views when views are available */
  engagementRate: number | null;
  topVisualTags: string[];
}

export interface CivitaiDigestTagCorrelation {
  tag: string;
  postCount: number;
  avgReactions: number;
  avgReactionsPerImage: number;
  medianReactions: number;
  /** Ratio vs overall tagged-post average reactions per image (e.g. 1.6 = 1.6x baseline) */
  baselineMultiple: number;
}

export interface CivitaiDigestPostLiftEvent {
  postId: number;
  postTitle: string | null;
  postCreatedAt: string;
  civitaiModelId: string;
  modelName: string;
  postReactions: number;
  baselineDailyDownloads: number;
  post48hDailyDownloads: number;
  liftPercent: number | null;
}

export interface CivitaiDigestGroupStat {
  key: string;
  label: string;
  postCount: number;
  avgImageCount: number;
  avgReactions: number;
  avgReactionsPerImage: number;
  avgComments: number;
}

export interface CivitaiDigestFormatBreakdown {
  overallAvgReactions: number;
  overallAvgReactionsPerImage: number;
  byDomain: CivitaiDigestGroupStat[];
  byStackType: CivitaiDigestGroupStat[];
  byPostType: CivitaiDigestGroupStat[];
  byDayOfWeek: CivitaiDigestGroupStat[];
}

export interface CivitaiDigestCommentSample {
  entityType: 'model' | 'post';
  entityName: string;
  author: string;
  createdAt: string | null;
  excerpt: string;
}

export type CivitaiStrategySignalLens = 'overall' | 'models' | 'posts' | 'monetization';

export interface CivitaiStrategySignal {
  id: string;
  title: string;
  priority: 'high' | 'medium' | 'low';
  lenses: CivitaiStrategySignalLens[];
  evidence: string;
  play: string;
}

export interface CivitaiAnalyticsDigestResponse {
  generatedAt: string;
  windowDays: CivitaiDigestWindowDays;
  modelIdFilter: string | null;
  dataCoverage: {
    historyDays: number;
    modelSnapshots: number;
    postSnapshots: number;
    versionSnapshots: number;
    buzzCompDays: number;
    viewsActive: boolean;
    modelsWithOnSiteGens: number;
  };
  portfolio: {
    followers: number | null;
    followersDelta: number | null;
    downloads: number | null;
    downloadsDelta: number | null;
    generations: number | null;
    generationsDelta: number | null;
    creatorScore: number | null;
    creatorScoreDelta: number | null;
    users30d: number | null;
    jobs30d: number | null;
    avgJobCost: number | null;
    buzzCompWindow: number;
    buzzGainedWindow: number;
    buzzSpentWindow: number;
  };
  models: CivitaiDigestModelRow[];
  topPosts: CivitaiDigestPostSummary[];
  bottomPosts: CivitaiDigestPostSummary[];
  tagCorrelations: CivitaiDigestTagCorrelation[];
  postToDownloadLift: {
    sampleCount: number;
    excludedLaunchDecayCount: number;
    avgLiftPercent: number | null;
    events: CivitaiDigestPostLiftEvent[];
  };
  formatBreakdown: CivitaiDigestFormatBreakdown;
  recentComments: CivitaiDigestCommentSample[];
  /** Creator Score category breakdown, tier ladder, next unlocks, and milestones */
  creatorJourney?: CivitaiCreatorJourneyDigest | null;
  /** Deterministic Civitai growth strategy signals triggered by actual telemetry thresholds */
  strategySignals?: CivitaiStrategySignal[];
}
