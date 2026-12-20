export type CivitaiTrendsPeriod = 'Day' | 'Week' | 'Month';

export type CivitaiTrendsModelType = 'All' | 'LORA' | 'Checkpoint';

export type CivitaiTrendsDomain = 'civitai.com' | 'civitai.red';

export interface CivitaiTrendingTagEntry {
  tag: string;
  count: number;
  pct: number;
  totalDownloads: number;
  totalThumbsUp: number;
  sampleModels: string[];
}

export interface CivitaiTrendingBaseModelEntry {
  baseModel: string;
  count: number;
  pct: number;
  totalDownloads: number;
  topTags: string[];
}

export interface CivitaiTrendsSummaryResponse {
  period: CivitaiTrendsPeriod;
  modelType: CivitaiTrendsModelType;
  domain: CivitaiTrendsDomain;
  fetchedAt: string;
  cached: boolean;
  sampledModels: number;
  baseModels: CivitaiTrendingBaseModelEntry[];
  tags: CivitaiTrendingTagEntry[];
}
