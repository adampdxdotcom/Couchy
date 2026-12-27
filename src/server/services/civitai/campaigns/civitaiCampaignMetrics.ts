import { db } from '../../../db.ts';
import type {
  CivitaiCampaignArchetype,
  CivitaiCampaignCalibrationResponse,
  CivitaiCampaignLeaderboardOption,
  CivitaiCampaignMetricKind,
  CivitaiCampaignModelOption,
  CivitaiCampaignPacePoint,
  CivitaiCampaignPaceStatus,
} from '../../../../shared/civitaiCampaignTypes.ts';
import { buildCivitaiAnalyticsDigest } from '../analytics/civitaiAnalyticsDigestService.ts';

const DAY_MS = 86_400_000;

export interface CampaignMetricTargetInput {
  archetype: CivitaiCampaignArchetype;
  metricKind: CivitaiCampaignMetricKind;
  targetDomain?: 'civitai.com' | 'civitai.red' | null;
  targetLeaderboardId?: string | null;
  targetModelId?: string | null;
}

export interface CampaignMetricEvaluation {
  currentValue: number;
  deltaValue: number;
  unitLabel: string;
  lowerIsBetter: boolean;
  progressPct: number;
  overdrivePct: number;
  paceStatus: CivitaiCampaignPaceStatus;
  expectedPacePct: number;
  projectedFinishValue: number | null;
  daysElapsed: number;
  daysRemaining: number;
  isPastEndDate: boolean;
  paceSeries: CivitaiCampaignPacePoint[];
}

function toYmd(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function formatShortDay(ymd: string): string {
  const parts = ymd.split('-');
  if (parts.length !== 3) return ymd;
  const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthIdx = Math.max(0, Math.min(11, Number(parts[1]) - 1));
  return `${monthNames[monthIdx]} ${Number(parts[2])}`;
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

/** Returns display unit and direction metadata for a campaign metric kind. */
export function getMetricKindMeta(metricKind: CivitaiCampaignMetricKind): {
  unitLabel: string;
  lowerIsBetter: boolean;
} {
  switch (metricKind) {
    case 'leaderboard_rank':
      return { unitLabel: 'Rank', lowerIsBetter: true };
    case 'model_downloads':
      return { unitLabel: 'downloads', lowerIsBetter: false };
    case 'model_thumbs_up':
      return { unitLabel: 'thumbs-up', lowerIsBetter: false };
    case 'followers_delta':
      return { unitLabel: 'followers', lowerIsBetter: false };
    case 'buzz_earned':
      return { unitLabel: 'Buzz', lowerIsBetter: false };
    case 'posts_published':
      return { unitLabel: 'posts', lowerIsBetter: false };
    case 'post_reactions':
      return { unitLabel: 'reactions', lowerIsBetter: false };
  }
}

/** Returns the default metric kind associated with each campaign archetype. */
export function defaultMetricKindForArchetype(
  archetype: CivitaiCampaignArchetype
): CivitaiCampaignMetricKind {
  switch (archetype) {
    case 'leaderboard_climb':
      return 'leaderboard_rank';
    case 'model_push':
      return 'model_downloads';
    case 'follower_sprint':
      return 'followers_delta';
    case 'buzz_run':
      return 'buzz_earned';
    case 'consistency_engagement':
      return 'posts_published';
  }
}

/** Reads the latest SQLite baseline value for a metric target right before campaign launch. */
export function readCurrentMetricBaseline(target: CampaignMetricTargetInput): number {
  switch (target.metricKind) {
    case 'leaderboard_rank': {
      if (!target.targetLeaderboardId) return 200;
      const domain = target.targetDomain === 'civitai.red' ? 'civitai.red' : 'civitai.com';
      const row = db
        .prepare(
          `SELECT position FROM civitai_leaderboard_snapshots
           WHERE domain = ? AND LOWER(leaderboard_id) = LOWER(?)
           ORDER BY captured_at DESC LIMIT 1`
        )
        .get(domain, target.targetLeaderboardId) as { position: number } | undefined;
      return row ? Number(row.position) : 200;
    }
    case 'model_downloads':
    case 'model_thumbs_up': {
      if (!target.targetModelId) return 0;
      const col = target.metricKind === 'model_downloads' ? 'download_count' : 'thumbs_up_count';
      const row = db
        .prepare(
          `SELECT ${col} AS val FROM civitai_model_metric_snapshots
           WHERE civitai_model_id = ?
           ORDER BY captured_at DESC LIMIT 1`
        )
        .get(String(target.targetModelId)) as { val: number } | undefined;
      return Number(row?.val ?? 0);
    }
    case 'followers_delta': {
      const row = db
        .prepare(
          `SELECT follower_count AS val FROM civitai_creator_metric_snapshots
           ORDER BY captured_at DESC LIMIT 1`
        )
        .get() as { val: number } | undefined;
      return Number(row?.val ?? 0);
    }
    case 'buzz_earned':
    case 'posts_published':
    case 'post_reactions':
      // Window-accumulated metrics always start from 0 at launch
      return 0;
  }
}

/** Fetches cumulative daily actual values inside [startsAt, cutoffIso] for the Ghost-Pace sparkline. */
function readDailyActualMap(
  target: CampaignMetricTargetInput,
  startsAt: string,
  cutoffIso: string
): Map<string, number> {
  const byDay = new Map<string, number>();
  const startDay = startsAt.slice(0, 10);
  const endDay = cutoffIso.slice(0, 10);

  if (target.metricKind === 'leaderboard_rank' && target.targetLeaderboardId) {
    const domain = target.targetDomain === 'civitai.red' ? 'civitai.red' : 'civitai.com';
    const rows = db
      .prepare(
        `SELECT substr(captured_at, 1, 10) AS day, position
         FROM civitai_leaderboard_snapshots
         WHERE domain = ? AND LOWER(leaderboard_id) = LOWER(?)
           AND substr(captured_at, 1, 10) >= ? AND substr(captured_at, 1, 10) <= ?
         ORDER BY captured_at ASC`
      )
      .all(domain, target.targetLeaderboardId, startDay, endDay) as Array<{
      day: string;
      position: number;
    }>;
    for (const r of rows) byDay.set(r.day, Number(r.position));
    return byDay;
  }

  if (
    (target.metricKind === 'model_downloads' || target.metricKind === 'model_thumbs_up') &&
    target.targetModelId
  ) {
    const col = target.metricKind === 'model_downloads' ? 'download_count' : 'thumbs_up_count';
    const rows = db
      .prepare(
        `SELECT substr(captured_at, 1, 10) AS day, ${col} AS val
         FROM civitai_model_metric_snapshots
         WHERE civitai_model_id = ?
           AND substr(captured_at, 1, 10) >= ? AND substr(captured_at, 1, 10) <= ?
         ORDER BY captured_at ASC`
      )
      .all(String(target.targetModelId), startDay, endDay) as Array<{ day: string; val: number }>;
    for (const r of rows) byDay.set(r.day, Number(r.val));
    return byDay;
  }

  if (target.metricKind === 'followers_delta') {
    const rows = db
      .prepare(
        `SELECT substr(captured_at, 1, 10) AS day, follower_count AS val
         FROM civitai_creator_metric_snapshots
         WHERE substr(captured_at, 1, 10) >= ? AND substr(captured_at, 1, 10) <= ?
         ORDER BY captured_at ASC`
      )
      .all(startDay, endDay) as Array<{ day: string; val: number }>;
    for (const r of rows) byDay.set(r.day, Number(r.val));
    return byDay;
  }

  if (target.metricKind === 'buzz_earned') {
    const rows = db
      .prepare(
        `SELECT bucket_date AS day, COALESCE(SUM(gained_buzz), 0) AS gained
         FROM civitai_buzz_report_buckets
         WHERE window_type = 'day' AND bucket_date >= ? AND bucket_date <= ?
         GROUP BY bucket_date
         ORDER BY bucket_date ASC`
      )
      .all(startDay, endDay) as Array<{ day: string; gained: number }>;

    if (rows.length > 0) {
      let running = 0;
      for (const r of rows) {
        running += Number(r.gained || 0);
        byDay.set(r.day, running);
      }
      return byDay;
    }

    // Fallback to buzz transactions ledger if report buckets are empty
    const txRows = db
      .prepare(
        `SELECT tx_day AS day, COALESCE(SUM(amount), 0) AS gained
         FROM civitai_buzz_transactions
         WHERE direction = 'in' AND tx_day >= ? AND tx_day <= ?
         GROUP BY tx_day
         ORDER BY tx_day ASC`
      )
      .all(startDay, endDay) as Array<{ day: string; gained: number }>;
    let running = 0;
    for (const r of txRows) {
      running += Number(r.gained || 0);
      byDay.set(r.day, running);
    }
    return byDay;
  }

  if (target.metricKind === 'posts_published' || target.metricKind === 'post_reactions') {
    const rows = db
      .prepare(
        `SELECT substr(COALESCE(post_created_at, stats_synced_at), 1, 10) AS day,
                COUNT(*) AS post_cnt,
                COALESCE(SUM(reaction_count), 0) AS reaction_sum
         FROM civitai_account_posts
         WHERE COALESCE(post_created_at, stats_synced_at) >= ?
           AND COALESCE(post_created_at, stats_synced_at) <= ?
         GROUP BY day
         ORDER BY day ASC`
      )
      .all(startsAt, cutoffIso) as Array<{ day: string; post_cnt: number; reaction_sum: number }>;
    let running = 0;
    for (const r of rows) {
      running += target.metricKind === 'posts_published' ? Number(r.post_cnt || 0) : Number(r.reaction_sum || 0);
      byDay.set(r.day, running);
    }
    return byDay;
  }

  return byDay;
}

/**
 * Evaluates live or frozen progress, pace status, projection, and daily Ghost-Pace sparkline points.
 */
export function evaluateCampaignMetrics(params: {
  archetype: CivitaiCampaignArchetype;
  metricKind: CivitaiCampaignMetricKind;
  targetDomain?: 'civitai.com' | 'civitai.red' | null;
  targetLeaderboardId?: string | null;
  targetModelId?: string | null;
  baselineValue: number;
  targetValue: number;
  finalValue: number | null;
  status: string;
  startsAt: string;
  endsAt: string;
  nowIso?: string;
}): CampaignMetricEvaluation {
  const { unitLabel, lowerIsBetter } = getMetricKindMeta(params.metricKind);
  const nowMs = Date.parse(params.nowIso ?? new Date().toISOString());
  const startMs = Date.parse(params.startsAt);
  const endMs = Date.parse(params.endsAt);
  const totalDurationMs = Math.max(DAY_MS, endMs - startMs);
  const totalDays = Math.max(1, Math.round(totalDurationMs / DAY_MS));

  const isArchived = params.status !== 'active';
  const effectiveNowMs = isArchived ? Math.min(nowMs, endMs) : nowMs;
  const elapsedMs = Math.max(0, Math.min(totalDurationMs, effectiveNowMs - startMs));
  const daysElapsed = Math.min(totalDays, Math.max(1, Math.ceil(elapsedMs / DAY_MS)));
  const daysRemaining = Math.max(0, Math.ceil((endMs - nowMs) / DAY_MS));
  const isPastEndDate = nowMs >= endMs;

  const cutoffIso = new Date(Math.min(effectiveNowMs, endMs)).toISOString();
  const dailyMap = readDailyActualMap(
    {
      archetype: params.archetype,
      metricKind: params.metricKind,
      targetDomain: params.targetDomain,
      targetLeaderboardId: params.targetLeaderboardId,
      targetModelId: params.targetModelId,
    },
    params.startsAt,
    cutoffIso
  );

  // Determine current metric value (frozen final value if archived, otherwise latest live SQLite read)
  let currentValue: number;
  if (isArchived && params.finalValue !== null) {
    currentValue = Number(params.finalValue);
  } else if (
    params.metricKind === 'buzz_earned' ||
    params.metricKind === 'posts_published' ||
    params.metricKind === 'post_reactions'
  ) {
    const values = Array.from(dailyMap.values());
    currentValue = values.length > 0 ? values[values.length - 1] : 0;
  } else {
    const latestFromMap = Array.from(dailyMap.values()).at(-1);
    currentValue =
      latestFromMap !== undefined
        ? latestFromMap
        : readCurrentMetricBaseline({
            archetype: params.archetype,
            metricKind: params.metricKind,
            targetDomain: params.targetDomain,
            targetLeaderboardId: params.targetLeaderboardId,
            targetModelId: params.targetModelId,
          });
  }

  // Delta toward goal (positive always means progress in the desired direction)
  const deltaValue = lowerIsBetter
    ? params.baselineValue - currentValue
    : currentValue - params.baselineValue;

  const requiredDelta = lowerIsBetter
    ? Math.max(1, params.baselineValue - params.targetValue)
    : Math.max(1, params.targetValue - params.baselineValue);

  const rawRatio = deltaValue / requiredDelta;
  const progressPct = round1(Math.max(0, Math.min(100, rawRatio * 100)));
  const overdrivePct = rawRatio > 1 ? round1(Math.min(100, (rawRatio - 1) * 100)) : 0;

  const expectedPacePct = round1(Math.min(100, Math.max(0, (elapsedMs / totalDurationMs) * 100)));

  let paceStatus: CivitaiCampaignPaceStatus;
  if (rawRatio >= 1) {
    paceStatus = 'overdrive';
  } else if (progressPct >= expectedPacePct + 6) {
    paceStatus = 'ahead';
  } else if (progressPct + 8 < expectedPacePct && elapsedMs >= DAY_MS * 0.5) {
    paceStatus = 'behind';
  } else {
    paceStatus = 'on_pace';
  }

  // Project final value based on elapsed rate (only after at least 12h elapsed)
  let projectedFinishValue: number | null = null;
  if (elapsedMs >= DAY_MS * 0.5) {
    const pacePerDay = deltaValue / (elapsedMs / DAY_MS);
    const projectedDelta = pacePerDay * totalDays;
    projectedFinishValue = lowerIsBetter
      ? Math.max(1, Math.round(params.baselineValue - projectedDelta))
      : Math.max(0, Math.round(params.baselineValue + projectedDelta));
  }

  // Build Ghost-Pace daily series from Day 0 .. totalDays
  const paceSeries: CivitaiCampaignPacePoint[] = [];
  const todayYmd = toYmd(effectiveNowMs);
  let lastKnownActual: number = params.baselineValue;

  for (let d = 0; d <= totalDays; d++) {
    const dayMs = startMs + d * DAY_MS;
    const ymd = toYmd(dayMs);
    const frac = d / totalDays;
    const targetPaceValue = lowerIsBetter
      ? round1(params.baselineValue - (params.baselineValue - params.targetValue) * frac)
      : round1(params.baselineValue + (params.targetValue - params.baselineValue) * frac);

    let actualValue: number | null = null;
    if (ymd <= todayYmd) {
      if (dailyMap.has(ymd)) {
        lastKnownActual = dailyMap.get(ymd)!;
      } else if (d === totalDays && isArchived && params.finalValue !== null) {
        lastKnownActual = params.finalValue;
      } else if (ymd === todayYmd) {
        lastKnownActual = currentValue;
      }
      actualValue = round1(lastKnownActual);
    }

    paceSeries.push({
      date: ymd,
      label: formatShortDay(ymd),
      actualValue,
      targetPaceValue,
    });
  }

  return {
    currentValue: round1(currentValue),
    deltaValue: round1(deltaValue),
    unitLabel,
    lowerIsBetter,
    progressPct,
    overdrivePct,
    paceStatus,
    expectedPacePct,
    projectedFinishValue,
    daysElapsed,
    daysRemaining,
    isPastEndDate,
    paceSeries,
  };
}

/**
 * Builds calibration data from local SQLite snapshots to help the Setup Modal and Local LLM
 * propose realistic campaign targets.
 */
export function buildCampaignCalibrationData(llm: {
  online: boolean;
  selectedModel: string | null;
}): CivitaiCampaignCalibrationResponse {
  const nowIso = new Date().toISOString();
  const cutoff30dIso = new Date(Date.now() - 30 * DAY_MS).toISOString();
  const cutoff30dDay = cutoff30dIso.slice(0, 10);

  const activeRows = db
    .prepare("SELECT slot FROM civitai_campaigns WHERE status = 'active'")
    .all() as Array<{ slot: string }>;
  const hasPrimary = activeRows.some((r) => r.slot === 'primary');
  const hasSideQuest = activeRows.some((r) => r.slot === 'side_quest');

  // Followers baseline & 30d delta
  const creatorSnaps = db
    .prepare(
      `SELECT follower_count, captured_at FROM civitai_creator_metric_snapshots
       WHERE captured_at >= ? ORDER BY captured_at ASC`
    )
    .all(cutoff30dIso) as Array<{ follower_count: number; captured_at: string }>;
  const latestCreator = db
    .prepare(
      `SELECT follower_count FROM civitai_creator_metric_snapshots
       ORDER BY captured_at DESC LIMIT 1`
    )
    .get() as { follower_count: number } | undefined;
  const followersCurrent = Number(latestCreator?.follower_count ?? 0);
  const followers30dDelta =
    creatorSnaps.length >= 2
      ? Math.max(0, Number(creatorSnaps[creatorSnaps.length - 1].follower_count) - Number(creatorSnaps[0].follower_count))
      : 0;

  // 30d Buzz earned
  const buzzRow = db
    .prepare(
      `SELECT COALESCE(SUM(gained_buzz), 0) AS gained
       FROM civitai_buzz_report_buckets
       WHERE window_type = 'day' AND bucket_date >= ?`
    )
    .get(cutoff30dDay) as { gained: number } | undefined;
  let buzz30dEarned = Number(buzzRow?.gained ?? 0);
  if (buzz30dEarned === 0) {
    const txRow = db
      .prepare(
        `SELECT COALESCE(SUM(amount), 0) AS gained
         FROM civitai_buzz_transactions
         WHERE direction = 'in' AND tx_day >= ?`
      )
      .get(cutoff30dDay) as { gained: number } | undefined;
    buzz30dEarned = Number(txRow?.gained ?? 0);
  }

  // 30d posts & median reactions
  const postRows = db
    .prepare(
      `SELECT reaction_count FROM civitai_account_posts
       WHERE COALESCE(post_created_at, stats_synced_at) >= ?
       ORDER BY reaction_count ASC`
    )
    .all(cutoff30dIso) as Array<{ reaction_count: number }>;
  const posts30dCount = postRows.length;
  const medianPostReactions30d =
    postRows.length > 0
      ? Number(postRows[Math.floor(postRows.length / 2)].reaction_count || 0)
      : 0;

  // Best weekdays from analytics digest (safe try/catch for sparse DBs)
  let bestWeekdays: string[] = [];
  try {
    const digest = buildCivitaiAnalyticsDigest({ windowDays: 30, nowIso });
    bestWeekdays = (digest.formatBreakdown?.byDayOfWeek ?? [])
      .filter((w) => w.postCount >= 2)
      .sort((a, b) => b.avgReactionsPerImage - a.avgReactionsPerImage)
      .slice(0, 2)
      .map((w) => w.label);
  } catch {
    bestWeekdays = [];
  }

  // Unshared 4-star / 5-star gallery images ready for promotion
  const unsharedRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM images i
       INNER JOIN ratings r ON r.content_hash = i.content_hash
       WHERE i.is_missing = 0 AND COALESCE(r.is_archived, 0) = 0 AND COALESCE(r.rating, 0) >= 4
         AND NOT EXISTS (SELECT 1 FROM image_civitai_drafts d WHERE d.image_id = i.id)`
    )
    .get() as { cnt: number } | undefined;

  // Latest leaderboard placements across domains
  const lbRows = db
    .prepare(
      `SELECT s.domain, s.leaderboard_id, s.leaderboard_title, s.position, s.score, s.captured_at
       FROM civitai_leaderboard_snapshots s
       INNER JOIN (
         SELECT domain, leaderboard_id, MAX(captured_at) AS max_at
         FROM civitai_leaderboard_snapshots
         GROUP BY domain, leaderboard_id
       ) latest
         ON s.domain = latest.domain
        AND s.leaderboard_id = latest.leaderboard_id
        AND s.captured_at = latest.max_at
       ORDER BY s.position ASC
       LIMIT 30`
    )
    .all() as Array<{
    domain: string;
    leaderboard_id: string;
    leaderboard_title: string;
    position: number;
    score: number | null;
    captured_at: string;
  }>;

  const leaderboards: CivitaiCampaignLeaderboardOption[] = lbRows.map((r) => ({
    domain: r.domain === 'civitai.red' ? 'civitai.red' : 'civitai.com',
    leaderboardId: r.leaderboard_id,
    leaderboardTitle: r.leaderboard_title || r.leaderboard_id,
    currentPosition: Number(r.position),
    currentScore: r.score !== null ? Number(r.score) : null,
    capturedAt: r.captured_at,
  }));

  // Uploaded / tracked Civitai models with latest stats & 30d delta
  const modelIds = db
    .prepare(
      `SELECT DISTINCT civitai_model_id FROM civitai_model_metric_snapshots
       ORDER BY civitai_model_id DESC LIMIT 40`
    )
    .all() as Array<{ civitai_model_id: string }>;

  const nameLookupRows = db
    .prepare('SELECT civitai_id, name FROM models WHERE civitai_id IS NOT NULL')
    .all() as Array<{ civitai_id: string; name: string }>;
  const modelNameMap = new Map<string, string>(
    nameLookupRows.map((r) => [String(r.civitai_id).trim(), r.name])
  );

  const models: CivitaiCampaignModelOption[] = [];
  for (const { civitai_model_id } of modelIds) {
    const snaps = db
      .prepare(
        `SELECT download_count, thumbs_up_count, captured_at
         FROM civitai_model_metric_snapshots
         WHERE civitai_model_id = ?
         ORDER BY captured_at ASC`
      )
      .all(civitai_model_id) as Array<{
      download_count: number;
      thumbs_up_count: number;
      captured_at: string;
    }>;
    if (snaps.length === 0) continue;
    const latest = snaps[snaps.length - 1];
    const windowStartSnap = snaps.find((s) => s.captured_at >= cutoff30dIso) ?? snaps[0];
    models.push({
      civitaiModelId: civitai_model_id,
      name: modelNameMap.get(civitai_model_id) || `Model #${civitai_model_id}`,
      currentDownloads: Number(latest.download_count || 0),
      currentThumbsUp: Number(latest.thumbs_up_count || 0),
      downloads30dDelta: Math.max(
        0,
        Number(latest.download_count || 0) - Number(windowStartSnap.download_count || 0)
      ),
      thumbsUp30dDelta: Math.max(
        0,
        Number(latest.thumbs_up_count || 0) - Number(windowStartSnap.thumbs_up_count || 0)
      ),
    });
  }
  models.sort((a, b) => b.currentDownloads - a.currentDownloads);

  return {
    generatedAt: nowIso,
    llmOnline: llm.online,
    llmModel: llm.selectedModel,
    activeSlots: { hasPrimary, hasSideQuest },
    baselines: {
      followersCurrent,
      followers30dDelta,
      buzz30dEarned,
      posts30dCount,
      medianPostReactions30d,
      bestWeekdays,
      unsharedHighRatedImages: Number(unsharedRow?.cnt ?? 0),
    },
    leaderboards,
    models,
  };
}
