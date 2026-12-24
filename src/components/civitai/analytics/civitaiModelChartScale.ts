import type {
  CivitaiModelHistoryBucket,
  CivitaiModelPostMarker,
  CivitaiPerformancePeriod,
} from '../../../shared/apiTypes.ts';

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const CLUSTER_THRESHOLD_PX = 14;

export interface TimeScaledBucketPoint {
  idx: number;
  x: number;
  tsMs: number;
  bucket: CivitaiModelHistoryBucket;
}

export interface TimeScaledPostCluster {
  id: string;
  x: number;
  tsMs: number;
  posts: CivitaiModelPostMarker[];
}

export interface TimeScaledTick {
  x: number;
  tsMs: number;
  label: string;
}

export interface TimeScaledChartLayout {
  domainMinMs: number;
  domainMaxMs: number;
  bucketPoints: TimeScaledBucketPoint[];
  postClusters: TimeScaledPostCluster[];
  xTicks: TimeScaledTick[];
  xForTs: (tsMs: number) => number;
  findNearestBucketIdx: (svgX: number) => number | null;
}

/**
 * Resolves a canonical UTC timestamp for each bucket so daily/monthly points space
 * evenly by calendar period regardless of what hour a snapshot happened to be taken.
 */
export function parseBucketCenterMs(
  bucket: CivitaiModelHistoryBucket,
  period: CivitaiPerformancePeriod
): number {
  const key = bucket.bucketKey;
  if (period === 'day') {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2})$/.exec(key);
    if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], 30, 0);
  } else if (period === 'year') {
    const m = /^(\d{4})-(\d{2})$/.exec(key);
    if (m) return Date.UTC(+m[1], +m[2] - 1, 15, 12, 0, 0);
  } else {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
    if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], 12, 0, 0);
  }
  const fallback = Date.parse(bucket.capturedAt);
  return Number.isFinite(fallback) ? fallback : 0;
}

function formatAxisTick(tsMs: number, period: CivitaiPerformancePeriod): string {
  const d = new Date(tsMs);
  const mon = MONTH_SHORT[d.getUTCMonth()];
  if (period === 'day') {
    const hh = String(d.getUTCHours()).padStart(2, '0');
    return `${mon} ${d.getUTCDate()} ${hh}:00`;
  }
  if (period === 'year') {
    return `${mon} ${d.getUTCFullYear()}`;
  }
  return `${mon} ${d.getUTCDate()}`;
}

/**
 * Computes a true time-scaled X layout for snapshot buckets and photo post markers,
 * clustering nearby post markers so overlapping timestamps render cleanly as a single pin.
 */
export function buildTimeScaledChartLayout(params: {
  buckets: CivitaiModelHistoryBucket[];
  postMarkers: CivitaiModelPostMarker[];
  period: CivitaiPerformancePeriod;
  padLeft: number;
  plotW: number;
}): TimeScaledChartLayout {
  const { buckets, postMarkers, period, padLeft, plotW } = params;

  const bucketTs = buckets.map((b) => parseBucketCenterMs(b, period));
  const parsedPosts = postMarkers
    .map((post) => ({ post, tsMs: Date.parse(post.postedAt) }))
    .filter((p) => Number.isFinite(p.tsMs))
    .sort((a, b) => a.tsMs - b.tsMs);

  const allTs = [
    ...bucketTs.filter((t) => t > 0),
    ...parsedPosts.map((p) => p.tsMs),
  ];

  let domainMinMs = allTs.length > 0 ? Math.min(...allTs) : 0;
  let domainMaxMs = allTs.length > 0 ? Math.max(...allTs) : 0;

  // Pad degenerate single-point ranges so the point sits centered in the plot
  if (domainMaxMs - domainMinMs < 60 * 60 * 1000) {
    const padMs = period === 'day' ? 6 * 60 * 60 * 1000 : 12 * 60 * 60 * 1000;
    domainMinMs -= padMs;
    domainMaxMs += padMs;
  }

  const spanMs = Math.max(1, domainMaxMs - domainMinMs);
  const xForTs = (tsMs: number): number => {
    const ratio = (tsMs - domainMinMs) / spanMs;
    const clamped = Math.max(0, Math.min(1, ratio));
    return padLeft + clamped * plotW;
  };

  const bucketPoints: TimeScaledBucketPoint[] = buckets.map((bucket, idx) => {
    const tsMs = bucketTs[idx];
    return { idx, tsMs, x: xForTs(tsMs), bucket };
  });

  // Group posts whose pins would overlap horizontally into clean clusters
  const postClusters: TimeScaledPostCluster[] = [];
  for (const item of parsedPosts) {
    const x = xForTs(item.tsMs);
    const prev = postClusters[postClusters.length - 1];
    if (prev && Math.abs(x - prev.x) <= CLUSTER_THRESHOLD_PX) {
      prev.posts.push(item.post);
      // Keep cluster anchored at the average x of its members
      const sumX = prev.posts.reduce((acc, p) => acc + xForTs(Date.parse(p.postedAt)), 0);
      prev.x = sumX / prev.posts.length;
    } else {
      postClusters.push({
        id: `post-${item.post.postId}`,
        x,
        tsMs: item.tsMs,
        posts: [item.post],
      });
    }
  }

  // Generate 4–6 evenly spaced calendar/time ticks across the true time domain
  const xTicks: TimeScaledTick[] = [];
  if (buckets.length <= 1 && parsedPosts.length === 0) {
    if (bucketPoints[0]) {
      xTicks.push({
        x: bucketPoints[0].x,
        tsMs: bucketPoints[0].tsMs,
        label: bucketPoints[0].bucket.label,
      });
    }
  } else {
    const tickCount = period === 'day' ? 5 : 6;
    const seenLabels = new Set<string>();
    for (let i = 0; i < tickCount; i++) {
      const frac = i / (tickCount - 1);
      const tsMs = domainMinMs + frac * spanMs;
      const label = formatAxisTick(tsMs, period);
      if (seenLabels.has(label) && i !== tickCount - 1) continue;
      seenLabels.add(label);
      xTicks.push({ x: xForTs(tsMs), tsMs, label });
    }
  }

  const findNearestBucketIdx = (svgX: number): number | null => {
    if (bucketPoints.length === 0) return null;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (const pt of bucketPoints) {
      const dist = Math.abs(pt.x - svgX);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = pt.idx;
      }
    }
    return bestIdx;
  };

  return {
    domainMinMs,
    domainMaxMs,
    bucketPoints,
    postClusters,
    xTicks,
    xForTs,
    findNearestBucketIdx,
  };
}
