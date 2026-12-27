import crypto from 'node:crypto';
import { db } from '../../../db.ts';
import type {
  CivitaiAdvisorBarCompareBy,
  CivitaiAdvisorBarItem,
  CivitaiAdvisorChartKind,
  CivitaiAdvisorChartMetric,
  CivitaiAdvisorChartRequest,
  CivitaiAdvisorChartSpec,
} from '../../../../shared/civitaiAdvisorChartTypes.ts';
import { buildModelMetadataLookup } from './civitaiAnalyticsDigestModels.ts';
import {
  buildCivitaiAnalyticsDigest,
  normalizeDigestWindowDays,
} from './civitaiAnalyticsDigestService.ts';
import { parseUtcTimestampMs } from './civitaiAnalyticsTimeContext.ts';
import { round1 } from '../core/civitaiParseUtils.ts';

const DAY_MS = 86_400_000;
const MAX_LINE_POINTS = 24;

function shortDateLabel(iso: string): string {
  const ms = parseUtcTimestampMs(iso);
  if (!ms) return String(iso || '').slice(5, 10);
  const d = new Date(ms);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

/** Downsamples a chronological snapshot array to at most `maxPoints` evenly spaced points, keeping first & last. */
function downsampleRows<T>(rows: T[], maxPoints = MAX_LINE_POINTS): T[] {
  if (rows.length <= maxPoints) return rows;
  const out: T[] = [];
  const step = (rows.length - 1) / (maxPoints - 1);
  for (let i = 0; i < maxPoints; i++) {
    out.push(rows[Math.round(i * step)]);
  }
  return out;
}

/** Keeps the latest snapshot per UTC day so noisy intraday polls produce clean daily chart points. */
function collapseLatestPerDay<T extends { captured_at: string }>(rows: T[]): T[] {
  const byDay = new Map<string, T>();
  for (const row of rows) {
    const dayKey = String(row.captured_at || '').slice(0, 10);
    byDay.set(dayKey, row);
  }
  return Array.from(byDay.values());
}

function makeChartId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
}

function buildCreatorScoreChart(req: CivitaiAdvisorChartRequest, nowMs: number): CivitaiAdvisorChartSpec | null {
  const days = Math.min(365, Math.max(7, Number(req.days) || 30));
  const cutoffIso = new Date(nowMs - days * DAY_MS).toISOString();

  const rows = db
    .prepare(
      `SELECT captured_at, total_score, scores_json
       FROM civitai_creator_score_snapshots
       WHERE captured_at >= ?
       ORDER BY captured_at ASC`
    )
    .all(cutoffIso) as Array<{ captured_at: string; total_score: number; scores_json: string | null }>;

  const sampled = downsampleRows(collapseLatestPerDay(rows));
  if (sampled.length < 2) return null;

  const labels = sampled.map((r) => shortDateLabel(r.captured_at));
  const totals = sampled.map((r) => Number(r.total_score || 0));
  const delta = totals[totals.length - 1] - totals[0];

  return {
    id: makeChartId('score'),
    kind: 'creator_score',
    title: req.title?.trim() || `Creator Score (${days}d)`,
    subtitle: `${totals[totals.length - 1].toLocaleString()} pts (${delta >= 0 ? '+' : ''}${delta.toLocaleString()} over ${days}d)`,
    data: {
      layout: 'line',
      labels,
      unit: 'pts',
      series: [{ key: 'total', label: 'Total Score', color: '#818cf8', values: totals }],
    },
  };
}

function buildGrowthChart(req: CivitaiAdvisorChartRequest, nowMs: number): CivitaiAdvisorChartSpec | null {
  const days = Math.min(365, Math.max(7, Number(req.days) || 30));
  const cutoffIso = new Date(nowMs - days * DAY_MS).toISOString();
  const metric: CivitaiAdvisorChartMetric = req.metric || 'downloads';

  if (metric === 'creatorScore') {
    return buildCreatorScoreChart(req, nowMs);
  }

  const rows = db
    .prepare(
      `SELECT captured_at, follower_count, download_count, generation_count, thumbs_up_count
       FROM civitai_creator_metric_snapshots
       WHERE captured_at >= ?
       ORDER BY captured_at ASC`
    )
    .all(cutoffIso) as Array<{
      captured_at: string;
      follower_count: number;
      download_count: number;
      generation_count: number;
      thumbs_up_count: number;
    }>;

  const sampled = downsampleRows(collapseLatestPerDay(rows));
  if (sampled.length < 2) return null;

  const metricMap: Record<
    string,
    { label: string; color: string; unit: string; pick: (r: (typeof sampled)[number]) => number }
  > = {
    followers: { label: 'Followers', color: '#38bdf8', unit: 'followers', pick: (r) => Number(r.follower_count || 0) },
    downloads: { label: 'Downloads', color: '#818cf8', unit: 'downloads', pick: (r) => Number(r.download_count || 0) },
    reactions: { label: 'Reactions', color: '#fbbf24', unit: 'reactions', pick: (r) => Number(r.thumbs_up_count || 0) },
    thumbsUp: { label: 'Thumbs Up', color: '#fbbf24', unit: 'thumbs up', pick: (r) => Number(r.thumbs_up_count || 0) },
    generations: { label: 'Generations', color: '#34d399', unit: 'gens', pick: (r) => Number(r.generation_count || 0) },
  };
  const cfg = metricMap[metric] ?? metricMap.downloads;
  const values = sampled.map(cfg.pick);
  const delta = values[values.length - 1] - values[0];

  return {
    id: makeChartId('growth'),
    kind: 'growth',
    title: req.title?.trim() || `Creator ${cfg.label} (${days}d)`,
    subtitle: `${values[values.length - 1].toLocaleString()} total (${delta >= 0 ? '+' : ''}${delta.toLocaleString()} in ${days}d)`,
    data: {
      layout: 'line',
      labels: sampled.map((r) => shortDateLabel(r.captured_at)),
      unit: cfg.unit,
      series: [{ key: metric, label: cfg.label, color: cfg.color, values }],
    },
  };
}

function buildModelTrendChart(req: CivitaiAdvisorChartRequest, nowMs: number): CivitaiAdvisorChartSpec | null {
  const days = Math.min(365, Math.max(7, Number(req.days) || 30));
  const cutoffIso = new Date(nowMs - days * DAY_MS).toISOString();
  const q = String(req.modelQuery || '').trim().toLowerCase();
  const { byModelId } = buildModelMetadataLookup();

  let targetId: string | null = null;
  let targetName = '';

  if (q) {
    for (const [id, meta] of byModelId.entries()) {
      if (
        id === q ||
        meta.name.toLowerCase().includes(q) ||
        (meta.characterName && meta.characterName.toLowerCase().includes(q))
      ) {
        targetId = id;
        targetName = meta.name;
        break;
      }
    }
  } else {
    // Fallback to the most recently snapshotted model if modelQuery was omitted
    const latest = db
      .prepare(`SELECT civitai_model_id FROM civitai_model_metric_snapshots ORDER BY captured_at DESC LIMIT 1`)
      .get() as { civitai_model_id?: string } | undefined;
    if (latest?.civitai_model_id) {
      targetId = String(latest.civitai_model_id);
      targetName = byModelId.get(targetId)?.name || `Model #${targetId}`;
    }
  }
  if (!targetId) return null;

  const rows = db
    .prepare(
      `SELECT captured_at, download_count, thumbs_up_count, generation_count, photo_reaction_count
       FROM civitai_model_metric_snapshots
       WHERE civitai_model_id = ? AND captured_at >= ?
       ORDER BY captured_at ASC`
    )
    .all(targetId, cutoffIso) as Array<{
      captured_at: string;
      download_count: number;
      thumbs_up_count: number;
      generation_count: number;
      photo_reaction_count: number;
    }>;

  const sampled = downsampleRows(collapseLatestPerDay(rows));
  if (sampled.length < 2) return null;

  const metric = req.metric || 'downloads';
  const metricCfg =
    metric === 'reactions'
      ? { label: 'Photo Reactions', color: '#fbbf24', unit: 'reactions', pick: (r: (typeof sampled)[number]) => Number(r.photo_reaction_count || 0) }
      : metric === 'thumbsUp'
        ? { label: 'Thumbs Up', color: '#34d399', unit: 'thumbs up', pick: (r: (typeof sampled)[number]) => Number(r.thumbs_up_count || 0) }
        : metric === 'generations'
          ? { label: 'On-Site Gens', color: '#38bdf8', unit: 'gens', pick: (r: (typeof sampled)[number]) => Number(r.generation_count || 0) }
          : { label: 'Downloads', color: '#818cf8', unit: 'downloads', pick: (r: (typeof sampled)[number]) => Number(r.download_count || 0) };

  const values = sampled.map(metricCfg.pick);
  const delta = values[values.length - 1] - values[0];

  return {
    id: makeChartId('model'),
    kind: 'model_trend',
    title: req.title?.trim() || `${targetName} — ${metricCfg.label} (${days}d)`,
    subtitle: `${values[values.length - 1].toLocaleString()} total (${delta >= 0 ? '+' : ''}${delta.toLocaleString()} in ${days}d)`,
    data: {
      layout: 'line',
      labels: sampled.map((r) => shortDateLabel(r.captured_at)),
      unit: metricCfg.unit,
      series: [{ key: metric, label: metricCfg.label, color: metricCfg.color, values }],
    },
  };
}

function buildBarCompareChart(
  req: CivitaiAdvisorChartRequest,
  nowIso: string
): CivitaiAdvisorChartSpec | null {
  const windowDays = normalizeDigestWindowDays(req.days ?? 30);
  const compareBy: CivitaiAdvisorBarCompareBy = req.compareBy || 'models_downloads';
  const digest = buildCivitaiAnalyticsDigest({ windowDays, nowIso });

  let title = req.title?.trim() || '';
  let subtitle = `${windowDays}d window`;
  let unit = '';
  let items: CivitaiAdvisorBarItem[] = [];

  if (compareBy === 'models_buzz') {
    title = title || `Top Models by Buzz Earned (${windowDays}d)`;
    unit = 'Buzz';
    items = [...digest.models]
      .filter((m) => m.buzzCompWindow > 0)
      .sort((a, b) => b.buzzCompWindow - a.buzzCompWindow)
      .slice(0, 8)
      .map((m) => ({ label: m.name, value: m.buzzCompWindow, color: '#fbbf24' }));
  } else if (compareBy === 'models_reactions') {
    title = title || `Top Models by Thumbs Up (${windowDays}d)`;
    unit = 'thumbs up';
    const useDelta = digest.models.some((m) => m.thumbsUpDelta > 0);
    subtitle = useDelta ? `Thumbs-up gained (${windowDays}d)` : 'All-time thumbs up';
    items = [...digest.models]
      .sort((a, b) =>
        useDelta ? b.thumbsUpDelta - a.thumbsUpDelta : b.thumbsUpTotal - a.thumbsUpTotal
      )
      .slice(0, 8)
      .map((m) => ({
        label: m.name,
        value: useDelta ? m.thumbsUpDelta : m.thumbsUpTotal,
        color: '#34d399',
      }))
      .filter((i) => i.value > 0);
  } else if (compareBy === 'tags_reactions') {
    title = title || `Top Visual Tags by Avg Reactions (${windowDays}d)`;
    unit = 'avg reactions';
    items = [...digest.tagCorrelations]
      .sort((a, b) => b.avgReactions - a.avgReactions)
      .slice(0, 8)
      .map((t) => ({
        label: t.tag,
        value: round1(t.avgReactions),
        sublabel: `${t.postCount} posts`,
        color: '#38bdf8',
      }));
  } else if (compareBy === 'posts_reactions') {
    title = title || `Top Posts by Reactions (${windowDays}d)`;
    unit = 'reactions';
    items = digest.topPosts.slice(0, 8).map((p) => ({
      label: p.title || `Post #${p.postId}`,
      value: p.reactionCount,
      sublabel: p.domain === 'civitai.red' ? '.red' : '.com',
      color: '#f472b6',
    }));
  } else if (compareBy === 'domains') {
    title = title || `civitai.com vs civitai.red Avg Reactions (${windowDays}d)`;
    unit = 'avg reactions';
    items = digest.formatBreakdown.byDomain
      .map((g, idx) => ({
        label: g.label,
        value: round1(g.avgReactions),
        sublabel: `${g.postCount} posts`,
        color: g.key.includes('red') ? '#fb7185' : idx === 0 ? '#818cf8' : '#34d399',
      }))
      .filter((i) => i.value > 0);
  } else {
    title = title || `Top Models by Downloads (${windowDays}d)`;
    unit = 'downloads';
    const useDelta = digest.models.some((m) => m.downloadsDelta > 0);
    subtitle = useDelta ? `Downloads gained (${windowDays}d)` : 'All-time downloads';
    items = [...digest.models]
      .sort((a, b) =>
        useDelta ? b.downloadsDelta - a.downloadsDelta : b.downloadsTotal - a.downloadsTotal
      )
      .slice(0, 8)
      .map((m) => ({
        label: m.name,
        value: useDelta ? m.downloadsDelta : m.downloadsTotal,
        color: '#818cf8',
      }))
      .filter((i) => i.value > 0);
  }

  if (items.length === 0) return null;

  return {
    id: makeChartId('bar'),
    kind: 'bar_compare',
    title,
    subtitle,
    data: { layout: 'bar', items, unit },
  };
}

/**
 * Deterministic SQLite-backed chart builder invoked by the Advisor's `render_chart` tool
 * and article draft generator so charts always plot real synced numbers.
 */
export function buildAdvisorChartFromSqlite(
  rawReq: Partial<CivitaiAdvisorChartRequest>,
  options?: { nowIso?: string }
): { chart: CivitaiAdvisorChartSpec | null; error?: string } {
  const kind = String(rawReq.kind || '').trim() as CivitaiAdvisorChartKind;
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const nowMs = parseUtcTimestampMs(nowIso) || Date.now();

  const req: CivitaiAdvisorChartRequest = {
    kind,
    days: rawReq.days !== undefined ? Number(rawReq.days) : undefined,
    modelQuery: typeof rawReq.modelQuery === 'string' ? rawReq.modelQuery : undefined,
    metric: rawReq.metric,
    compareBy: rawReq.compareBy,
    title: typeof rawReq.title === 'string' ? rawReq.title.slice(0, 100) : undefined,
  };

  let chart: CivitaiAdvisorChartSpec | null = null;
  if (kind === 'creator_score') {
    chart = buildCreatorScoreChart(req, nowMs);
  } else if (kind === 'growth') {
    chart = buildGrowthChart(req, nowMs);
  } else if (kind === 'model_trend') {
    chart = buildModelTrendChart(req, nowMs);
  } else if (kind === 'bar_compare') {
    chart = buildBarCompareChart(req, nowIso);
  } else {
    return { chart: null, error: `Unsupported chart kind "${kind}".` };
  }

  if (!chart) {
    return { chart: null, error: 'Not enough local SQLite snapshots/data to plot that chart yet.' };
  }
  return { chart };
}
