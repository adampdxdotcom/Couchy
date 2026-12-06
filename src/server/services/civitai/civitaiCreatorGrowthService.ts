import { db } from '../../db.ts';
import type { CivitaiUserProfileResponse } from '../../../shared/apiTypes.ts';
import type {
  CivitaiCreatorGrowthResponse,
  CivitaiGrowthAvailableModel,
  CivitaiGrowthBucket,
  CivitaiGrowthLeaderboardOption,
  CivitaiGrowthModelOverlaySeries,
  CivitaiGrowthModelReleaseMarker,
  CivitaiPerformancePeriod,
  CivitaiUploadedModelPerformanceItem,
} from '../../../shared/civitaiPerformanceTypes.ts';

export const MAX_GROWTH_OVERLAY_MODELS = 3;

const CREATOR_HEARTBEAT_MS = 6 * 60 * 60 * 1000;
const LEADERBOARD_HEARTBEAT_MS = 20 * 60 * 60 * 1000;
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

interface CreatorSnapshotRow {
  id: number;
  captured_at: string;
  follower_count: number;
  download_count: number;
  generation_count: number;
  upload_count: number;
  thumbs_up_count: number;
  tipped_amount_count: number;
}

interface LeaderboardSnapshotRow {
  id: number;
  captured_at: string;
  domain: string;
  leaderboard_id: string;
  leaderboard_title: string;
  position: number;
  score: number | null;
}

interface ModelSnapshotRow {
  id: number;
  civitai_model_id: string;
  captured_at: string;
  download_count: number;
}

function parseUtcMs(raw: string | null | undefined): number {
  if (!raw || !String(raw).trim()) return 0;
  const s = String(raw).trim();
  const normalized = s.includes('T') ? (s.endsWith('Z') ? s : `${s}Z`) : `${s.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : 0;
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

function makeLeaderboardKey(domain: string, leaderboardId: string): string {
  return `${domain}:${leaderboardId}`;
}

/**
 * Persists deduplicated creator-level metric snapshots and dual-domain leaderboard ranks
 * from a fetched Civitai user profile response.
 */
export function recordCivitaiCreatorProfileSnapshots(
  profile: Pick<
    CivitaiUserProfileResponse,
    'connected' | 'stats' | 'leaderboardRanks' | 'leaderboardRanksByDomain'
  >,
  nowIso: string = new Date().toISOString()
): { creatorInserted: boolean; leaderboardInsertedCount: number } {
  if (!profile.connected) {
    return { creatorInserted: false, leaderboardInsertedCount: 0 };
  }

  const nowMs = parseUtcMs(nowIso) || Date.now();
  let creatorInserted = false;
  let leaderboardInsertedCount = 0;

  const s = profile.stats;
  const hasAnyCreatorMetric =
    s.followerCount !== null ||
    s.downloadCount !== null ||
    s.generationCount !== null ||
    s.uploadCount !== null ||
    s.thumbsUpCount !== null ||
    s.tippedAmountCount !== null;

  const tx = db.transaction(() => {
    if (hasAnyCreatorMetric) {
      const latest = db
        .prepare(
          `SELECT * FROM civitai_creator_metric_snapshots
           ORDER BY captured_at DESC, id DESC
           LIMIT 1`
        )
        .get() as CreatorSnapshotRow | undefined;

      const followers = Math.max(0, Number(s.followerCount ?? latest?.follower_count ?? 0));
      const downloads = Math.max(0, Number(s.downloadCount ?? latest?.download_count ?? 0));
      const generations = Math.max(0, Number(s.generationCount ?? latest?.generation_count ?? 0));
      const uploads = Math.max(0, Number(s.uploadCount ?? latest?.upload_count ?? 0));
      const thumbsUp = Math.max(0, Number(s.thumbsUpCount ?? latest?.thumbs_up_count ?? 0));
      const tipped = Math.max(0, Number(s.tippedAmountCount ?? latest?.tipped_amount_count ?? 0));

      const changed =
        !latest ||
        Number(latest.follower_count) !== followers ||
        Number(latest.download_count) !== downloads ||
        Number(latest.generation_count) !== generations ||
        Number(latest.upload_count) !== uploads ||
        Number(latest.thumbs_up_count) !== thumbsUp ||
        Number(latest.tipped_amount_count) !== tipped;

      const lastMs = latest ? parseUtcMs(latest.captured_at) : 0;
      const heartbeatDue = !latest || (lastMs > 0 && nowMs - lastMs >= CREATOR_HEARTBEAT_MS);

      if (changed || heartbeatDue) {
        db.prepare(
          `INSERT INTO civitai_creator_metric_snapshots (
             captured_at, follower_count, download_count, generation_count,
             upload_count, thumbs_up_count, tipped_amount_count
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(nowIso, followers, downloads, generations, uploads, thumbsUp, tipped);
        creatorInserted = true;
      }
    }

    // Collect dual-domain leaderboard entries (falling back to top-level leaderboardRanks if needed)
    const domainEntries: Array<{
      domain: 'civitai.com' | 'civitai.red';
      leaderboardId: string;
      title: string;
      position: number;
      score: number | null;
    }> = [];

    const byDomain = profile.leaderboardRanksByDomain;
    if (byDomain) {
      for (const domain of ['civitai.com', 'civitai.red'] as const) {
        for (const r of byDomain[domain] || []) {
          if (!r?.leaderboardId || !Number.isFinite(r.position) || r.position <= 0) continue;
          domainEntries.push({
            domain,
            leaderboardId: r.leaderboardId.trim(),
            title: (r.title || r.leaderboardId).trim(),
            position: Math.round(r.position),
            score: r.score !== null && r.score !== undefined && Number.isFinite(r.score)
              ? Math.round(r.score)
              : null,
          });
        }
      }
    } else {
      for (const r of profile.leaderboardRanks || []) {
        if (!r?.leaderboardId || !Number.isFinite(r.position) || r.position <= 0) continue;
        domainEntries.push({
          domain: r.url?.includes('civitai.red') ? 'civitai.red' : 'civitai.com',
          leaderboardId: r.leaderboardId.trim(),
          title: (r.title || r.leaderboardId).trim(),
          position: Math.round(r.position),
          score: r.score !== null && r.score !== undefined && Number.isFinite(r.score)
            ? Math.round(r.score)
            : null,
        });
      }
    }

    const selectLatestBoard = db.prepare(
      `SELECT * FROM civitai_leaderboard_snapshots
       WHERE domain = ? AND leaderboard_id = ?
       ORDER BY captured_at DESC, id DESC
       LIMIT 1`
    );
    const insertBoard = db.prepare(
      `INSERT INTO civitai_leaderboard_snapshots (
         captured_at, domain, leaderboard_id, leaderboard_title, position, score
       ) VALUES (?, ?, ?, ?, ?, ?)`
    );

    const seenBoardKeys = new Set<string>();
    for (const entry of domainEntries) {
      const dedupeKey = makeLeaderboardKey(entry.domain, entry.leaderboardId).toLowerCase();
      if (seenBoardKeys.has(dedupeKey)) continue;
      seenBoardKeys.add(dedupeKey);

      const latest = selectLatestBoard.get(entry.domain, entry.leaderboardId) as
        | LeaderboardSnapshotRow
        | undefined;
      const changed =
        !latest ||
        Number(latest.position) !== entry.position ||
        (latest.score ?? null) !== entry.score ||
        latest.leaderboard_title !== entry.title;
      const lastMs = latest ? parseUtcMs(latest.captured_at) : 0;
      const heartbeatDue = !latest || (lastMs > 0 && nowMs - lastMs >= LEADERBOARD_HEARTBEAT_MS);

      if (changed || heartbeatDue) {
        insertBoard.run(
          nowIso,
          entry.domain,
          entry.leaderboardId,
          entry.title,
          entry.position,
          entry.score
        );
        leaderboardInsertedCount += 1;
      }
    }
  });

  tx();
  return { creatorInserted, leaderboardInsertedCount };
}

/**
 * Lists all historically tracked leaderboard boards across `civitai.com` and `civitai.red`.
 */
export function listTrackedCivitaiLeaderboards(): CivitaiGrowthLeaderboardOption[] {
  const rows = db
    .prepare(
      `SELECT
         domain,
         leaderboard_id,
         MIN(position) AS best_position,
         COUNT(*) AS snapshot_count,
         MAX(captured_at) AS max_captured_at
       FROM civitai_leaderboard_snapshots
       GROUP BY domain, leaderboard_id`
    )
    .all() as Array<{
    domain: string;
    leaderboard_id: string;
    best_position: number;
    snapshot_count: number;
    max_captured_at: string;
  }>;

  const latestStmt = db.prepare(
    `SELECT leaderboard_title, position, score, captured_at
     FROM civitai_leaderboard_snapshots
     WHERE domain = ? AND leaderboard_id = ?
     ORDER BY captured_at DESC, id DESC
     LIMIT 1`
  );

  const options: CivitaiGrowthLeaderboardOption[] = rows.map((row) => {
    const latest = latestStmt.get(row.domain, row.leaderboard_id) as
      | { leaderboard_title: string; position: number; score: number | null; captured_at: string }
      | undefined;
    const domain = row.domain === 'civitai.red' ? 'civitai.red' : 'civitai.com';
    return {
      key: makeLeaderboardKey(domain, row.leaderboard_id),
      domain,
      leaderboardId: row.leaderboard_id,
      title: latest?.leaderboard_title || row.leaderboard_id,
      latestPosition: Number(latest?.position ?? row.best_position),
      bestPosition: Number(row.best_position),
      latestScore: latest?.score ?? null,
      latestCapturedAt: latest?.captured_at || row.max_captured_at,
      snapshotCount: Number(row.snapshot_count || 0),
    };
  });

  // Sort civitai.com first, then best current rank ascending, then title
  options.sort((a, b) => {
    if (a.domain !== b.domain) return a.domain === 'civitai.com' ? -1 : 1;
    if (a.latestPosition !== b.latestPosition) return a.latestPosition - b.latestPosition;
    return a.title.localeCompare(b.title);
  });

  return options;
}

/**
 * Aggregates creator metrics, selected leaderboard history, release drop markers,
 * and up to 3 overlaid model download curves into aligned D/W/M/Y buckets.
 */
export function getCivitaiCreatorGrowthHistory(options: {
  hasCivitaiKey: boolean;
  username: string | null;
  period: CivitaiPerformancePeriod;
  leaderboardKey?: string | null;
  overlayModelIds?: string[];
  models?: CivitaiUploadedModelPerformanceItem[];
  nowMs?: number;
}): CivitaiCreatorGrowthResponse {
  const nowMs = options.nowMs ?? Date.now();
  const syncedAt = new Date(nowMs).toISOString();
  const period = options.period;
  const windowSpanMs: Record<CivitaiPerformancePeriod, number> = {
    day: 24 * 60 * 60 * 1000,
    week: 7 * 24 * 60 * 60 * 1000,
    month: 30 * 24 * 60 * 60 * 1000,
    year: 365 * 24 * 60 * 60 * 1000,
  };
  const windowStartMs = nowMs - windowSpanMs[period];

  const creatorRows = db
    .prepare(`SELECT * FROM civitai_creator_metric_snapshots ORDER BY captured_at ASC, id ASC`)
    .all() as CreatorSnapshotRow[];

  const leaderboards = listTrackedCivitaiLeaderboards();
  const requestedBoardKey = (options.leaderboardKey || '').trim();
  const selectedBoard =
    leaderboards.find((b) => b.key === requestedBoardKey) ?? leaderboards[0] ?? null;
  const selectedLeaderboardKey = selectedBoard?.key ?? null;

  const boardRows: LeaderboardSnapshotRow[] = selectedBoard
    ? (db
        .prepare(
          `SELECT * FROM civitai_leaderboard_snapshots
           WHERE domain = ? AND leaderboard_id = ?
           ORDER BY captured_at ASC, id ASC`
        )
        .all(selectedBoard.domain, selectedBoard.leaderboardId) as LeaderboardSnapshotRow[])
    : [];

  const totalBoardSnapshotsRow = db
    .prepare(`SELECT COUNT(*) AS c FROM civitai_leaderboard_snapshots`)
    .get() as { c: number } | undefined;

  // Normalize & cap model overlays at MAX_GROWTH_OVERLAY_MODELS (3)
  const models = options.models ?? [];
  const modelById = new Map(models.map((m) => [String(m.civitaiId), m]));
  const overlayIds: string[] = [];
  for (const rawId of options.overlayModelIds ?? []) {
    const clean = String(rawId || '').trim();
    if (!clean || overlayIds.includes(clean)) continue;
    overlayIds.push(clean);
    if (overlayIds.length >= MAX_GROWTH_OVERLAY_MODELS) break;
  }

  // Load model snapshots for requested overlays
  const overlayRowsByModel = new Map<string, ModelSnapshotRow[]>();
  const selectModelRows = db.prepare(
    `SELECT id, civitai_model_id, captured_at, download_count
     FROM civitai_model_metric_snapshots
     WHERE civitai_model_id = ?
     ORDER BY captured_at ASC, id ASC`
  );
  for (const modelId of overlayIds) {
    overlayRowsByModel.set(modelId, selectModelRows.all(modelId) as ModelSnapshotRow[]);
  }

  // Partition creator snapshots into pre-window baseline and in-window grouped buckets
  let creatorBaseline: CreatorSnapshotRow | null = null;
  const creatorByBucket = new Map<
    string,
    { label: string; first: CreatorSnapshotRow; last: CreatorSnapshotRow }
  >();
  for (const row of creatorRows) {
    const tsMs = parseUtcMs(row.captured_at);
    if (!tsMs || tsMs > nowMs) continue;
    if (tsMs < windowStartMs) {
      creatorBaseline = row;
    } else {
      const { key, label } = getBucketInfo(tsMs, period);
      const existing = creatorByBucket.get(key);
      if (!existing) creatorByBucket.set(key, { label, first: row, last: row });
      else existing.last = row;
    }
  }

  // Partition leaderboard snapshots (never carry forward across unranked gaps)
  let boardBaseline: LeaderboardSnapshotRow | null = null;
  const boardByBucket = new Map<string, { label: string; last: LeaderboardSnapshotRow }>();
  for (const row of boardRows) {
    const tsMs = parseUtcMs(row.captured_at);
    if (!tsMs || tsMs > nowMs) continue;
    if (tsMs < windowStartMs) {
      boardBaseline = row;
    } else {
      const { key, label } = getBucketInfo(tsMs, period);
      boardByBucket.set(key, { label, last: row });
    }
  }

  // Partition overlay model snapshots
  const overlayState = new Map<
    string,
    {
      baseline: ModelSnapshotRow | null;
      byBucket: Map<string, { label: string; first: ModelSnapshotRow; last: ModelSnapshotRow }>;
    }
  >();
  for (const modelId of overlayIds) {
    let baseline: ModelSnapshotRow | null = null;
    const byBucket = new Map<
      string,
      { label: string; first: ModelSnapshotRow; last: ModelSnapshotRow }
    >();
    for (const row of overlayRowsByModel.get(modelId) || []) {
      const tsMs = parseUtcMs(row.captured_at);
      if (!tsMs || tsMs > nowMs) continue;
      if (tsMs < windowStartMs) {
        baseline = row;
      } else {
        const { key, label } = getBucketInfo(tsMs, period);
        const existing = byBucket.get(key);
        if (!existing) byBucket.set(key, { label, first: row, last: row });
        else existing.last = row;
      }
    }
    overlayState.set(modelId, { baseline, byBucket });
  }

  // Collect unified timeline bucket keys across creator, leaderboard, overlays, and in-window release drops
  const allBucketMeta = new Map<string, { label: string; capturedAt: string }>();
  const registerBucket = (key: string, label: string, capturedAt: string) => {
    const existing = allBucketMeta.get(key);
    if (!existing || capturedAt > existing.capturedAt) {
      allBucketMeta.set(key, { label, capturedAt });
    }
  };

  for (const [k, g] of creatorByBucket.entries()) registerBucket(k, g.label, g.last.captured_at);
  for (const [k, g] of boardByBucket.entries()) registerBucket(k, g.label, g.last.captured_at);
  for (const st of overlayState.values()) {
    for (const [k, g] of st.byBucket.entries()) registerBucket(k, g.label, g.last.captured_at);
  }

  // Include release markers that fall within the active window when we have at least some tracked history
  const hasAnyHistory =
    creatorRows.length > 0 ||
    boardRows.length > 0 ||
    Array.from(overlayRowsByModel.values()).some((r) => r.length > 0);

  const releaseMarkers: CivitaiGrowthModelReleaseMarker[] = [];
  for (const m of models) {
    const pubIso = m.publishedAt || null;
    if (!pubIso) continue;
    const pubMs = parseUtcMs(pubIso);
    if (!pubMs || pubMs < windowStartMs || pubMs > nowMs) continue;
    const { key, label } = getBucketInfo(pubMs, period);
    releaseMarkers.push({
      civitaiId: m.civitaiId,
      name: m.name,
      publishedAt: pubIso,
      bucketKey: key,
      previewUrl: m.previewUrl,
      civitaiUrl: m.civitaiUrl,
      downloadCount: m.stats.downloadCount,
      linkedCharacterName: m.linkedCharacter?.name ?? null,
    });
    if (hasAnyHistory) {
      registerBucket(key, label, pubIso);
    }
  }
  releaseMarkers.sort((a, b) => a.publishedAt.localeCompare(b.publishedAt));

  // If no in-window snapshots exist yet, surface the latest pre-window baseline so the user still sees a starting point
  if (allBucketMeta.size === 0 && (creatorBaseline || boardBaseline)) {
    const baseIso = creatorBaseline?.captured_at || boardBaseline!.captured_at;
    const baseMs = parseUtcMs(baseIso) || nowMs;
    const { key, label } = getBucketInfo(baseMs, period);
    registerBucket(key, label, baseIso);
    if (creatorBaseline) {
      creatorByBucket.set(key, { label, first: creatorBaseline, last: creatorBaseline });
      creatorBaseline = null;
    }
    if (boardBaseline) {
      boardByBucket.set(key, { label, last: boardBaseline });
      boardBaseline = null;
    }
  }

  const sortedKeys = Array.from(allBucketMeta.keys()).sort((a, b) => a.localeCompare(b));

  // Walk unified timeline building aligned creator & leaderboard buckets
  const buckets: CivitaiGrowthBucket[] = [];
  let prevCreator: CreatorSnapshotRow | null = creatorBaseline;
  let prevBoardPos: number | null = boardBaseline ? Number(boardBaseline.position) : null;

  for (const key of sortedKeys) {
    const meta = allBucketMeta.get(key)!;
    const cGroup = creatorByBucket.get(key);
    const bGroup = boardByBucket.get(key);

    let followersTotal: number | null = null;
    let followersDelta: number | null = null;
    let downloadsTotal: number | null = null;
    let downloadsDelta: number | null = null;
    let generationsTotal: number | null = null;
    let generationsDelta: number | null = null;
    let totalModelsTotal: number | null = null;
    let totalModelsDelta: number | null = null;

    if (cGroup) {
      const ref = prevCreator ?? cGroup.first;
      followersTotal = Number(cGroup.last.follower_count || 0);
      downloadsTotal = Number(cGroup.last.download_count || 0);
      generationsTotal = Number(cGroup.last.generation_count || 0);
      totalModelsTotal = Number(cGroup.last.upload_count || 0);

      // Followers and total models can legitimately fluctuate slightly, while downloads/generations are monotonic
      followersDelta = followersTotal - Number(ref.follower_count || 0);
      downloadsDelta = Math.max(0, downloadsTotal - Number(ref.download_count || 0));
      generationsDelta = Math.max(0, generationsTotal - Number(ref.generation_count || 0));
      totalModelsDelta = totalModelsTotal - Number(ref.upload_count || 0);
      prevCreator = cGroup.last;
    } else if (prevCreator) {
      // Carry forward cumulative creator totals across buckets introduced by leaderboard/release events
      followersTotal = Number(prevCreator.follower_count || 0);
      downloadsTotal = Number(prevCreator.download_count || 0);
      generationsTotal = Number(prevCreator.generation_count || 0);
      totalModelsTotal = Number(prevCreator.upload_count || 0);
      followersDelta = 0;
      downloadsDelta = 0;
      generationsDelta = 0;
      totalModelsDelta = 0;
    }

    let leaderboardPosition: number | null = null;
    let leaderboardDelta: number | null = null;
    if (bGroup) {
      leaderboardPosition = Number(bGroup.last.position);
      leaderboardDelta = prevBoardPos !== null ? prevBoardPos - leaderboardPosition : 0;
      prevBoardPos = leaderboardPosition;
    }

    buckets.push({
      bucketKey: key,
      label: meta.label,
      capturedAt: meta.capturedAt,
      followersTotal,
      followersDelta,
      downloadsTotal,
      downloadsDelta,
      generationsTotal,
      generationsDelta,
      totalModelsTotal,
      totalModelsDelta,
      leaderboardPosition,
      leaderboardDelta,
    });
  }

  // Build aligned overlay model download series across the exact same sortedKeys
  const modelOverlays: CivitaiGrowthModelOverlaySeries[] = overlayIds.map((modelId) => {
    const st = overlayState.get(modelId)!;
    const meta = modelById.get(modelId);
    let prevRow: ModelSnapshotRow | null = st.baseline;
    const points = sortedKeys.map((key) => {
      const mGroup = st.byBucket.get(key);
      if (mGroup) {
        const ref = prevRow ?? mGroup.first;
        const total = Number(mGroup.last.download_count || 0);
        const delta = Math.max(0, total - Number(ref.download_count || 0));
        prevRow = mGroup.last;
        return { bucketKey: key, downloadsTotal: total, downloadsDelta: delta };
      }
      if (prevRow) {
        return {
          bucketKey: key,
          downloadsTotal: Number(prevRow.download_count || 0),
          downloadsDelta: 0,
        };
      }
      return { bucketKey: key, downloadsTotal: null, downloadsDelta: null };
    });

    return {
      civitaiId: modelId,
      name: meta?.name || `Model #${modelId}`,
      publishedAt: meta?.publishedAt ?? null,
      previewUrl: meta?.previewUrl ?? null,
      downloadCount: meta?.stats.downloadCount ?? (prevRow ? Number(prevRow.download_count || 0) : 0),
      points,
    };
  });

  // Compute summary KPI cards & period deltas
  const latestCreator = creatorRows.length > 0 ? creatorRows[creatorRows.length - 1] : null;
  const firstInWindowCreator =
    creatorBaseline ??
    (sortedKeys.length > 0
      ? creatorByBucket.get(sortedKeys.find((k) => creatorByBucket.has(k)) || '')?.first ?? null
      : null);

  const firstBoardInWindow =
    boardBaseline ??
    (sortedKeys.length > 0
      ? boardByBucket.get(sortedKeys.find((k) => boardByBucket.has(k)) || '')?.last ?? null
      : null);
  const latestBoardRow = boardRows.length > 0 ? boardRows[boardRows.length - 1] : null;

  const firstTrackedCandidates = [
    creatorRows[0]?.captured_at ?? null,
    boardRows[0]?.captured_at ?? null,
  ].filter((v): v is string => Boolean(v));
  firstTrackedCandidates.sort();

  const availableModels: CivitaiGrowthAvailableModel[] = models.map((m) => ({
    civitaiId: m.civitaiId,
    name: m.name,
    type: m.type,
    publishedAt: m.publishedAt ?? null,
    previewUrl: m.previewUrl,
    civitaiUrl: m.civitaiUrl,
    downloadCount: m.stats.downloadCount,
    linkedCharacterName: m.linkedCharacter?.name ?? null,
    snapshotCount: m.snapshotCount,
  }));

  return {
    hasCivitaiKey: options.hasCivitaiKey,
    username: options.username,
    period,
    syncedAt,
    firstTrackedAt: firstTrackedCandidates[0] ?? null,
    creatorSnapshotCount: creatorRows.length,
    leaderboardSnapshotCount: Number(totalBoardSnapshotsRow?.c || 0),
    selectedLeaderboardKey,
    leaderboards,
    summary: {
      followers: latestCreator ? Number(latestCreator.follower_count) : null,
      followersPeriodDelta:
        latestCreator && firstInWindowCreator
          ? Number(latestCreator.follower_count) - Number(firstInWindowCreator.follower_count)
          : null,
      downloads: latestCreator ? Number(latestCreator.download_count) : null,
      downloadsPeriodDelta:
        latestCreator && firstInWindowCreator
          ? Math.max(0, Number(latestCreator.download_count) - Number(firstInWindowCreator.download_count))
          : null,
      generations: latestCreator ? Number(latestCreator.generation_count) : null,
      generationsPeriodDelta:
        latestCreator && firstInWindowCreator
          ? Math.max(0, Number(latestCreator.generation_count) - Number(firstInWindowCreator.generation_count))
          : null,
      totalModels: latestCreator ? Number(latestCreator.upload_count) : null,
      totalModelsPeriodDelta:
        latestCreator && firstInWindowCreator
          ? Number(latestCreator.upload_count) - Number(firstInWindowCreator.upload_count)
          : null,
      leaderboardPosition: latestBoardRow ? Number(latestBoardRow.position) : null,
      leaderboardPeriodDelta:
        latestBoardRow && firstBoardInWindow
          ? Number(firstBoardInWindow.position) - Number(latestBoardRow.position)
          : null,
      leaderboardTitle: selectedBoard?.title ?? null,
      leaderboardDomain: selectedBoard?.domain ?? null,
    },
    buckets,
    releaseMarkers,
    modelOverlays,
    availableModels,
  };
}
