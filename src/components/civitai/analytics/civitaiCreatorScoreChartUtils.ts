import type {
  CivitaiCreatorScoreBreakdown,
  CivitaiCreatorScoreHistoryPoint,
} from '../../../shared/civitaiCreatorJourneyTypes.ts';
import { formatShortDate } from '../civitaiFormatters.ts';

export type ScoreChartCoreKey = 'models' | 'images' | 'articles' | 'users';
export type ScoreChartMode = 'line' | 'gains' | 'stacked';

export interface ScoreChartCategoryMeta {
  key: ScoreChartCoreKey;
  label: string;
  hex: string;
  dotClass: string;
}

/** Matches the exact category colors used in the Score Breakdown rows above the chart. */
export const SCORE_CHART_CATEGORIES: ScoreChartCategoryMeta[] = [
  { key: 'models', label: 'Models', hex: '#6366f1', dotClass: 'bg-indigo-400' },
  { key: 'images', label: 'Images', hex: '#10b981', dotClass: 'bg-emerald-400' },
  { key: 'articles', label: 'Articles', hex: '#fbbf24', dotClass: 'bg-amber-400' },
  { key: 'users', label: 'Community / Users', hex: '#38bdf8', dotClass: 'bg-sky-400' },
];

export interface ScoreChartBucket {
  key: string;
  label: string;
  dateRangeLabel: string;
  totalScore: number;
  scoreDelta: number | null;
  totals: Record<ScoreChartCoreKey, number>;
  gains: Record<ScoreChartCoreKey, number>;
  positiveTotal: number;
  positiveGainSum: number;
  reportsAgainst: number;
  hasBreakdown: boolean;
}

function getCoreTotals(breakdown: CivitaiCreatorScoreBreakdown | null): Record<ScoreChartCoreKey, number> {
  return {
    models: Math.max(0, breakdown?.models ?? 0),
    images: Math.max(0, breakdown?.images ?? 0),
    articles: Math.max(0, breakdown?.articles ?? 0),
    users: Math.max(0, breakdown?.users ?? 0),
  };
}

/** Returns ISO week key (Monday YYYY-MM-DD) for grouping long 90d/365d series into crisp bars. */
function getWeekStartKey(ymd: string): string {
  const dt = new Date(`${ymd}T00:00:00Z`);
  if (Number.isNaN(dt.getTime())) return ymd;
  const day = dt.getUTCDay();
  const diffToMonday = day === 0 ? -6 : 1 - day;
  dt.setUTCDate(dt.getUTCDate() + diffToMonday);
  return dt.toISOString().slice(0, 10);
}

function fmtBucketDate(ymd: string): string {
  return formatShortDate(`${ymd}T12:00:00Z`) || ymd;
}

/**
 * Converts daily Creator Score snapshots into chart buckets (auto-bucketing to weeks
 * when a window has >28 daily points) and computes both cumulative totals and period gains.
 */
export function buildScoreChartBuckets(
  history: CivitaiCreatorScoreHistoryPoint[],
  baseline: CivitaiCreatorScoreHistoryPoint | null
): { buckets: ScoreChartBucket[]; isWeekly: boolean } {
  if (history.length === 0) return { buckets: [], isWeekly: false };

  const isWeekly = history.length > 28;
  const grouped: Array<{
    key: string;
    startDate: string;
    endDate: string;
    latest: CivitaiCreatorScoreHistoryPoint;
  }> = [];

  if (!isWeekly) {
    for (const pt of history) {
      grouped.push({ key: pt.date, startDate: pt.date, endDate: pt.date, latest: pt });
    }
  } else {
    const map = new Map<
      string,
      { key: string; startDate: string; endDate: string; latest: CivitaiCreatorScoreHistoryPoint }
    >();
    for (const pt of history) {
      const wk = getWeekStartKey(pt.date);
      const existing = map.get(wk);
      if (!existing) {
        map.set(wk, { key: wk, startDate: pt.date, endDate: pt.date, latest: pt });
      } else {
        existing.endDate = pt.date;
        existing.latest = pt;
      }
    }
    grouped.push(...map.values());
  }

  let prevPoint: CivitaiCreatorScoreHistoryPoint | null = baseline;
  const buckets: ScoreChartBucket[] = [];

  for (const g of grouped) {
    const curr = g.latest;
    const totals = getCoreTotals(curr.breakdown);
    const positiveTotal = totals.models + totals.images + totals.articles + totals.users;

    const gains: Record<ScoreChartCoreKey, number> = {
      models: 0,
      images: 0,
      articles: 0,
      users: 0,
    };

    if (prevPoint?.breakdown && curr.breakdown) {
      for (const cat of SCORE_CHART_CATEGORIES) {
        gains[cat.key] = curr.breakdown[cat.key] - prevPoint.breakdown[cat.key];
      }
    }

    const positiveGainSum =
      Math.max(0, gains.models) +
      Math.max(0, gains.images) +
      Math.max(0, gains.articles) +
      Math.max(0, gains.users);

    const startLabel = fmtBucketDate(g.startDate);
    const endLabel = fmtBucketDate(g.endDate);

    buckets.push({
      key: g.key,
      label: startLabel,
      dateRangeLabel: g.startDate === g.endDate ? startLabel : `${startLabel} – ${endLabel}`,
      totalScore: curr.totalScore,
      scoreDelta: prevPoint ? curr.totalScore - prevPoint.totalScore : null,
      totals,
      gains,
      positiveTotal,
      positiveGainSum,
      reportsAgainst: curr.breakdown?.reportsAgainst ?? 0,
      hasBreakdown: Boolean(curr.breakdown),
    });

    prevPoint = curr;
  }

  return { buckets, isWeekly };
}
