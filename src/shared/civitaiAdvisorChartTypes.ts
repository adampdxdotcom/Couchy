export type CivitaiAdvisorChartKind =
  | 'creator_score'
  | 'model_trend'
  | 'growth'
  | 'bar_compare';

export type CivitaiAdvisorChartMetric =
  | 'downloads'
  | 'reactions'
  | 'thumbsUp'
  | 'followers'
  | 'creatorScore'
  | 'generations';

export type CivitaiAdvisorBarCompareBy =
  | 'models_downloads'
  | 'models_buzz'
  | 'models_reactions'
  | 'tags_reactions'
  | 'posts_reactions'
  | 'domains';

export interface CivitaiAdvisorChartRequest {
  kind: CivitaiAdvisorChartKind;
  days?: number;
  modelQuery?: string;
  metric?: CivitaiAdvisorChartMetric;
  compareBy?: CivitaiAdvisorBarCompareBy;
  title?: string;
}

export interface CivitaiAdvisorChartSeries {
  key: string;
  label: string;
  color: string;
  values: number[];
}

export interface CivitaiAdvisorLineChartData {
  layout: 'line';
  labels: string[];
  series: CivitaiAdvisorChartSeries[];
  unit?: string;
}

export interface CivitaiAdvisorBarItem {
  label: string;
  value: number;
  sublabel?: string;
  color?: string;
}

export interface CivitaiAdvisorBarChartData {
  layout: 'bar';
  items: CivitaiAdvisorBarItem[];
  unit?: string;
}

export interface CivitaiAdvisorChartSpec {
  id: string;
  kind: CivitaiAdvisorChartKind;
  title: string;
  subtitle?: string;
  data: CivitaiAdvisorLineChartData | CivitaiAdvisorBarChartData;
}
