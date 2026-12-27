import { db } from '../../../db.ts';
import { getCivitaiModelPostMarkers } from './civitaiModelPostMarkers.ts';
import { parseUtcMs } from '../core/civitaiParseUtils.ts';
import type {
  CivitaiModelHistoryBucket,
  CivitaiModelPerformanceHistoryResponse,
  CivitaiPerformancePeriod,
  CivitaiUploadedModelPerformanceItem,
} from '../../../../shared/civitaiPerformanceTypes.ts';

const HEARTBEAT_INTERVAL_MS = 6 * 60 * 60 * 1000;
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export interface MetricSnapshotInput {
  civitaiId: string;
  stats: CivitaiUploadedModelPerformanceItem['stats'];
}

interface SnapshotRow {
  id: number;
  civitai_model_id: string;
  captured_at: string;
  download_count: number;
  thumbs_up_count: number;
  thumbs_down_count: number;
  comment_count: number;
  collected_count: number;
  tipped_amount_count: number;
  generation_count: number;
  photo_reaction_count: number;
  photo_comment_count: number;
}

/**
 * Records deduplicated metric snapshots into `civitai_model_metric_snapshots`.
 * Inserts when no baseline exists, any tracked metric changed, or >= 6 hours elapsed.
 */
export function recordCivitaiModelMetricSnapshots(
  items: MetricSnapshotInput[],
  nowIso: string = new Date().toISOString()
): { insertedCount: number } {
  if (items.length === 0) return { insertedCount: 0 };

  const nowMs = parseUtcMs(nowIso) || Date.now();
  const selectLatest = db.prepare(`
    SELECT * FROM civitai_model_metric_snapshots
    WHERE civitai_model_id = ?
    ORDER BY captured_at DESC, id DESC
    LIMIT 1
  `);
  const insertStmt = db.prepare(`
    INSERT INTO civitai_model_metric_snapshots (
      civitai_model_id,
      captured_at,
      download_count,
      thumbs_up_count,
      thumbs_down_count,
      comment_count,
      collected_count,
      tipped_amount_count,
      generation_count,
      photo_reaction_count,
      photo_comment_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let insertedCount = 0;
  const tx = db.transaction((records: MetricSnapshotInput[]) => {
    for (const item of records) {
      const modelId = String(item.civitaiId || '').trim();
      if (!modelId) continue;

      const latest = selectLatest.get(modelId) as SnapshotRow | undefined;
      const s = item.stats;
      const changed =
        !latest ||
        Number(latest.download_count) !== s.downloadCount ||
        Number(latest.thumbs_up_count) !== s.thumbsUpCount ||
        Number(latest.thumbs_down_count) !== s.thumbsDownCount ||
        Number(latest.comment_count) !== s.commentCount ||
        Number(latest.collected_count) !== s.collectedCount ||
        Number(latest.tipped_amount_count) !== s.tippedAmountCount ||
        Number(latest.generation_count) !== s.generationCount ||
        Number(latest.photo_reaction_count) !== s.photoReactionCount ||
        Number(latest.photo_comment_count) !== s.photoCommentCount;

      const lastMs = latest ? parseUtcMs(latest.captured_at) : 0;
      const heartbeatDue = !latest || (lastMs > 0 && nowMs - lastMs >= HEARTBEAT_INTERVAL_MS);

      if (changed || heartbeatDue) {
        insertStmt.run(
          modelId,
          nowIso,
          s.downloadCount,
          s.thumbsUpCount,
          s.thumbsDownCount,
          s.commentCount,
          s.collectedCount,
          s.tippedAmountCount,
          s.generationCount,
          s.photoReactionCount,
          s.photoCommentCount
        );
        insertedCount += 1;
      }
    }
  });

  tx(items);
  return { insertedCount };
}

function getBucketInfo(tsMs: number, period: CivitaiPerformancePeriod): { key: string; label: string } {
  const d = new Date(tsMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mon = MONTH_SHORT[d.getUTCMonth()];

  if (period === 'day') {
    return { key: `${yyyy}-${mm}-${dd}T${hh}`, label: `${mon} ${d.getUTCDate()} ${hh}:00` };
  }
  if (period === 'year') {
    return { key: `${yyyy}-${mm}`, label: `${mon} ${yyyy}` };
  }
  return { key: `${yyyy}-${mm}-${dd}`, label: `${mon} ${d.getUTCDate()}` };
}

/**
 * Aggregates local SQLite metric snapshots for a single Civitai model into D/W/M/Y buckets
 * containing both cumulative totals and per-bucket growth deltas.
 */
export function getCivitaiModelPerformanceHistory(
  civitaiModelId: string,
  period: CivitaiPerformancePeriod,
  nowMs: number = Date.now()
): CivitaiModelPerformanceHistoryResponse {
  const modelId = String(civitaiModelId || '').trim();
  const rows = db
    .prepare(`
      SELECT * FROM civitai_model_metric_snapshots
      WHERE civitai_model_id = ?
      ORDER BY captured_at ASC, id ASC
    `)
    .all(modelId) as SnapshotRow[];

  const windowSpanMs: Record<CivitaiPerformancePeriod, number> = {
    day: 24 * 60 * 60 * 1000,
    week: 7 * 24 * 60 * 60 * 1000,
    month: 30 * 24 * 60 * 60 * 1000,
    year: 365 * 24 * 60 * 60 * 1000,
  };
  const windowStartMs = nowMs - windowSpanMs[period];
  const postMarkers = getCivitaiModelPostMarkers({
    civitaiModelId: modelId,
    windowStartMs,
    nowMs,
  });

  if (rows.length === 0) {
    return {
      civitaiModelId: modelId,
      period,
      firstTrackedAt: null,
      snapshotCount: 0,
      buckets: [],
      postMarkers,
    };
  }

  let baselineBeforeWindow: SnapshotRow | null = null;
  const inWindow: Array<{ row: SnapshotRow; tsMs: number }> = [];

  for (const row of rows) {
    const tsMs = parseUtcMs(row.captured_at);
    if (!tsMs || tsMs > nowMs) continue;
    if (tsMs < windowStartMs) {
      baselineBeforeWindow = row;
    } else {
      inWindow.push({ row, tsMs });
    }
  }

  // If tracking exists only prior to this window, surface the latest baseline as current point
  if (inWindow.length === 0 && baselineBeforeWindow) {
    const baseMs = parseUtcMs(baselineBeforeWindow.captured_at) || nowMs;
    const { key, label } = getBucketInfo(baseMs, period);
    return {
      civitaiModelId: modelId,
      period,
      firstTrackedAt: rows[0].captured_at,
      snapshotCount: rows.length,
      buckets: [
        {
          bucketKey: key,
          label,
          capturedAt: baselineBeforeWindow.captured_at,
          downloadsTotal: Number(baselineBeforeWindow.download_count || 0),
          downloadsDelta: 0,
          thumbsUpTotal: Number(baselineBeforeWindow.thumbs_up_count || 0),
          thumbsUpDelta: 0,
          photoReactionsTotal: Number(baselineBeforeWindow.photo_reaction_count || 0),
          photoReactionsDelta: 0,
        },
      ],
      postMarkers,
    };
  }

  // Group in-window snapshots into ordered buckets keeping first & last snapshot per bucket
  const grouped = new Map<string, { label: string; first: SnapshotRow; last: SnapshotRow }>();
  for (const entry of inWindow) {
    const { key, label } = getBucketInfo(entry.tsMs, period);
    const existing = grouped.get(key);
    if (!existing) {
      grouped.set(key, { label, first: entry.row, last: entry.row });
    } else {
      existing.last = entry.row;
    }
  }

  const buckets: CivitaiModelHistoryBucket[] = [];
  let prevEnd: SnapshotRow | null = baselineBeforeWindow;

  for (const [bucketKey, group] of grouped.entries()) {
    const ref = prevEnd ?? group.first;
    const downloadsTotal = Number(group.last.download_count || 0);
    const thumbsUpTotal = Number(group.last.thumbs_up_count || 0);
    const photoReactionsTotal = Number(group.last.photo_reaction_count || 0);

    buckets.push({
      bucketKey,
      label: group.label,
      capturedAt: group.last.captured_at,
      downloadsTotal,
      downloadsDelta: Math.max(0, downloadsTotal - Number(ref.download_count || 0)),
      thumbsUpTotal,
      thumbsUpDelta: Math.max(0, thumbsUpTotal - Number(ref.thumbs_up_count || 0)),
      photoReactionsTotal,
      photoReactionsDelta: Math.max(0, photoReactionsTotal - Number(ref.photo_reaction_count || 0)),
    });

    prevEnd = group.last;
  }

  return {
    civitaiModelId: modelId,
    period,
    firstTrackedAt: rows[0].captured_at,
    snapshotCount: rows.length,
    buckets,
    postMarkers,
  };
}
