import type { LoraCategory } from './galleryTypes.ts';

/**
 * Visual tagger status, Help docs/chat payloads, and local generation/storage/usage stats types.
 */

export interface VisualTaggerStatus {
  enabled: boolean;
  threshold: number;
  device: 'cpu' | 'gpu';
  activeProvider: string;
  localModelsDir: string;
  modelDownloaded: boolean;
  isDownloading: boolean;
  downloadProgressPercent: number;
  downloadedBytes: number;
  totalDownloadBytes: number;
  downloadError: string | null;
  isScanning: boolean;
  isPaused: boolean;
  scannedCount: number;
  totalImagesCount: number;
  pendingCount: number;
  totalVisualTagsCount: number;
  lastError: string | null;
}

export interface HelpDocChapterSummary {
  slug: string;
  title: string;
  filename: string;
  anchorId: string;
}

export interface HelpDocSectionSummary {
  id: string;
  level: number;
  title: string;
  parentTitle: string | null;
  chapterSlug?: string;
  chapterTitle?: string;
}

export interface HelpReadmePayload {
  markdown: string;
  sections: HelpDocSectionSummary[];
  chapters?: HelpDocChapterSummary[];
  source?: 'docs' | 'readme';
  updatedAt: string;
}

export interface HelpChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  matchedSections?: Array<{ id: string; title: string; chapterTitle?: string }>;
  modelUsed?: string;
}

export type StatsPeriod = 'day' | 'week' | 'month' | 'year';

export type StatsGranularity =
  | 'hour'
  | 'half_hour'
  | 'quarter_hour'
  | 'day'
  | 'half_day'
  | '6_hour'
  | 'week'
  | 'month';

export interface GenerationStatsBucket {
  key: string;
  label: string;
  shortLabel: string;
  rangeLabel: string;
  count: number;
  /** Alternates 0 / 1 every calendar day (or bucket on week/month aggregates) for contrasting bar colors. */
  dayParity: 0 | 1;
  startIso: string;
  endIso: string;
}

export interface GenerationStatsResponse {
  period: StatsPeriod;
  granularity: StatsGranularity;
  anchorDate: string;
  rangeLabel: string;
  rangeStartIso: string;
  rangeEndIso: string;
  totalCount: number;
  totalAllTime: number;
  latestGenerationIso: string | null;
  peakBucket: {
    label: string;
    rangeLabel: string;
    count: number;
  } | null;
  averagePerBucket: number;
  buckets: GenerationStatsBucket[];
}

export interface StorageCategoryStat {
  count: number;
  sizeBytes: number;
  unsizedCount?: number;
}

export interface StorageUsageStatsResponse {
  comfy: {
    loras: StorageCategoryStat;
    baseModels: StorageCategoryStat;
    photos: StorageCategoryStat;
    totalBytes: number;
  };
  local: {
    importedImages: StorageCategoryStat;
    thumbnails: StorageCategoryStat;
    pendingDeleteModels: StorageCategoryStat & {
      eligibleCount: number;
      retentionHours: number;
      lastScanAt: string | null;
    };
    totalBytes: number;
  };
  totalTrackedBytes: number;
  generatedAt: string;
}

export type UsageRankSortMode = 'usage' | 'roll_score';

export interface UsageRankItem {
  id: number;
  name: string;
  subtitle?: string | null;
  usageCount: number;
  favoriteCount: number;
  rollScore: number;
  rollOddsPercent: number;
  usageRank: number;
  rollRank: number;
  rollEligible: boolean;
  excludedReasons: string[];
  category?: LoraCategory;
  baseModel?: string | null;
  baseGroup?: string | null;
  portraitImageId?: number | null;
}

export interface UsageRankGroup {
  totalCount: number;
  eligibleCount: number;
  totalUses: number;
  totalFavorites: number;
  topByUsage: UsageRankItem | null;
  topByRollScore: UsageRankItem | null;
  items: UsageRankItem[];
}

export interface LoraCategorySummary {
  category: LoraCategory;
  label: string;
  totalCount: number;
  eligibleCount: number;
  totalUses: number;
  topByUsage: UsageRankItem | null;
  topByRollScore: UsageRankItem | null;
}

export interface LibraryUsageStatsResponse {
  characters: UsageRankGroup;
  baseModels: UsageRankGroup;
  loras: UsageRankGroup;
  loraByCategory: LoraCategorySummary[];
  generatedAt: string;
}
