import { db } from '../../../db.ts';
import type {
  CivitaiCreatorJourneyDigest,
  CivitaiCreatorMilestoneItem,
  CivitaiCreatorScoreBreakdown,
  CivitaiCreatorScoreHistoryPoint,
  CivitaiCreatorScoreTier,
  CivitaiCreatorScoreUnlock,
} from '../../../../shared/civitaiCreatorJourneyTypes.ts';

/** Matches Civitai's SCORE_TIERS enamel accents (`creator-journey.constants.ts`). */
const TIER_ACCENTS: Record<string, string> = {
  spark: '#c92a2a',
  kindle: '#d9480f',
  flame: '#f76707',
  blaze: '#f59f00',
  beacon: '#e8b923',
  nova: '#3b5bdb',
  star: '#4dabf7',
  supernova: '#ae3ec9',
  legend: '#e9c46a',
  mythic: '#f76707',
};

const BREAKDOWN_KEYS: Array<keyof CivitaiCreatorScoreBreakdown> = [
  'models',
  'images',
  'articles',
  'users',
  'reportsActioned',
  'reportsAgainst',
  'staffAwarded',
];

export interface StoredCreatorJourneyPayload {
  version: 1;
  syncedAt: string;
  totalScore: number;
  aggregateScore: number;
  breakdown: CivitaiCreatorScoreBreakdown | null;
  tiers: CivitaiCreatorScoreTier[];
  unlocks: CivitaiCreatorScoreUnlock[];
  earnedCount: number;
  activityMilestones: CivitaiCreatorMilestoneItem[];
  earnedMilestones: CivitaiCreatorMilestoneItem[];
  unearnedSecretHints: Array<{ key: string; hint: string | null }>;
  winBreakdown: { challenges: number; crucibles: number } | null;
}

function toFiniteNum(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
}

function resolveTierAccent(key: string): string {
  const slug = key.replace(/^score:/i, '').toLowerCase();
  return TIER_ACCENTS[slug] || '#6366f1';
}

function normalizeIso(val: unknown): string | null {
  if (!val) return null;
  const s = String(val).trim();
  return s ? s : null;
}

/**
 * Extracts Civitai's per-category Creator Score breakdown from either a nested
 * `{ total, aggregate, breakdown: { ... } }` object or a flat `{ models, images, ... }` map.
 */
export function extractCreatorScoreBreakdown(raw: unknown): CivitaiCreatorScoreBreakdown | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const src =
    obj.breakdown && typeof obj.breakdown === 'object'
      ? (obj.breakdown as Record<string, unknown>)
      : obj;

  let hasAny = false;
  const result: CivitaiCreatorScoreBreakdown = {
    models: 0,
    images: 0,
    articles: 0,
    users: 0,
    reportsActioned: 0,
    reportsAgainst: 0,
    staffAwarded: 0,
  };

  for (const key of BREAKDOWN_KEYS) {
    const val = toFiniteNum(src[key]);
    if (val !== null) {
      result[key] = Math.round(val);
      hasAny = true;
    }
  }

  return hasAny ? result : null;
}

/**
 * Normalizes a live `creatorJourney.getMine` tRPC response into a compact,
 * storage-friendly payload for SQLite collector metadata.
 */
export function parseCreatorJourneyPayload(
  raw: Record<string, any>,
  syncedAt: string
): StoredCreatorJourneyPayload {
  const scoresObj =
    (raw.scores && typeof raw.scores === 'object' ? raw.scores : null) ??
    (raw.score && typeof raw.score === 'object' ? raw.score : null);

  const breakdown = extractCreatorScoreBreakdown(scoresObj);
  const rawTotal =
    toFiniteNum(raw.totalScore) ??
    toFiniteNum(raw.creatorScore) ??
    toFiniteNum(scoresObj?.total) ??
    toFiniteNum(raw.aggregateScore) ??
    0;
  const totalScore = Math.max(0, Math.round(rawTotal));
  const rawAggregate = toFiniteNum(scoresObj?.aggregate) ?? toFiniteNum(raw.aggregateScore) ?? totalScore;
  const aggregateScore = Math.max(totalScore, Math.round(rawAggregate));

  const earnedRaw: any[] = Array.isArray(raw.earned)
    ? raw.earned
    : Array.isArray(raw.achieved)
      ? raw.achieved
      : Array.isArray(raw.achievements)
        ? raw.achievements
        : [];
  const earnedKeySet = new Set<string>(
    earnedRaw.map((item) => String(item?.key || '').trim()).filter(Boolean)
  );

  const rawTiers: any[] = Array.isArray(raw.tiers) ? raw.tiers : [];
  const tiers: CivitaiCreatorScoreTier[] = rawTiers
    .map((t) => {
      const key = String(t?.key || '').trim();
      const threshold = toFiniteNum(t?.threshold);
      if (!key || threshold === null) return null;
      const earned = earnedKeySet.has(key) || totalScore >= threshold;
      return {
        key,
        name: String(t?.name || key),
        threshold: Math.round(threshold),
        earned,
        rarity: toFiniteNum(t?.rarity),
        accent: resolveTierAccent(key),
      };
    })
    .filter((t): t is CivitaiCreatorScoreTier => t !== null)
    .sort((a, b) => a.threshold - b.threshold);

  const rawUnlocks: any[] = Array.isArray(raw.unlocks) ? raw.unlocks : [];
  const unlocks: CivitaiCreatorScoreUnlock[] = rawUnlocks
    .map((u) => {
      const key = String(u?.key || '').trim();
      const minScore = toFiniteNum(u?.minScore);
      const label = String(u?.label || '').trim();
      if (!key || minScore === null || !label) return null;
      const scoreKind: 'total' | 'aggregate' = u?.scoreKind === 'aggregate' ? 'aggregate' : 'total';
      const compareScore = scoreKind === 'aggregate' ? aggregateScore : totalScore;
      return {
        key,
        minScore: Math.round(minScore),
        label,
        surface: String(u?.surface || 'general'),
        scoreKind,
        reached: compareScore >= minScore,
      };
    })
    .filter((u): u is CivitaiCreatorScoreUnlock => u !== null)
    .sort((a, b) => a.minScore - b.minScore);

  const rawActivityList: any[] = Array.isArray(raw.activity?.milestones)
    ? raw.activity.milestones
    : [];
  const activityMilestones: CivitaiCreatorMilestoneItem[] = rawActivityList
    .map((m) => {
      const key = String(m?.key || '').trim();
      if (!key) return null;
      const threshold = toFiniteNum(m?.threshold);
      const current = toFiniteNum(m?.current);
      const earned = Boolean(m?.earned || earnedKeySet.has(key));
      const progressPct =
        threshold && threshold > 0 && current !== null
          ? Math.min(100, Math.max(0, Math.round((current / threshold) * 100)))
          : earned
            ? 100
            : null;
      return {
        key,
        track: String(m?.track || 'activity'),
        measure: typeof m?.measure === 'string' ? m.measure : null,
        name: String(m?.name || key),
        description: typeof m?.description === 'string' ? m.description : null,
        hint: typeof m?.hint === 'string' ? m.hint : null,
        threshold: threshold !== null ? Math.round(threshold) : null,
        current: current !== null ? Math.round(current) : null,
        progressPct,
        earned,
        achievedAt: normalizeIso(m?.achievedAt),
        rarity: toFiniteNum(m?.rarity),
        isSecret: key.startsWith('hidden:'),
      };
    })
    .filter((m): m is CivitaiCreatorMilestoneItem => m !== null);

  // Build rarity lookup from tiers + activity so earned milestones can show rarity %
  const rarityByKey = new Map<string, number>();
  for (const t of tiers) {
    if (t.rarity !== null) rarityByKey.set(t.key, t.rarity);
  }
  for (const m of activityMilestones) {
    if (m.rarity !== null) rarityByKey.set(m.key, m.rarity);
  }

  const earnedMilestones: CivitaiCreatorMilestoneItem[] = earnedRaw
    .map((e): CivitaiCreatorMilestoneItem | null => {
      const key = String(e?.key || '').trim();
      if (!key) return null;
      const threshold = toFiniteNum(e?.threshold);
      return {
        key,
        track: String(e?.track || 'milestone'),
        measure: null,
        name: String(e?.name || key),
        description: typeof e?.description === 'string' ? e.description : null,
        hint: typeof e?.hint === 'string' ? e.hint : null,
        threshold: threshold !== null ? Math.round(threshold) : null,
        current: threshold !== null ? Math.round(threshold) : null,
        progressPct: 100,
        earned: true,
        achievedAt: normalizeIso(e?.achievedAt),
        rarity: rarityByKey.get(key) ?? null,
        isSecret: String(e?.track || '') === 'hidden',
      };
    })
    .filter((m): m is CivitaiCreatorMilestoneItem => m !== null);

  const rawSecrets: any[] = Array.isArray(raw.secrets) ? raw.secrets : [];
  const unearnedSecretHints = rawSecrets
    .filter((s) => !s?.earned)
    .map((s) => ({
      key: String(s?.key || ''),
      hint: typeof s?.hint === 'string' && s.hint.trim() ? s.hint.trim() : null,
    }))
    .filter((s) => Boolean(s.key));

  const wb = raw.activity?.winBreakdown;
  const winBreakdown =
    wb && typeof wb === 'object'
      ? {
          challenges: Math.max(0, Math.round(Number(wb.challenges || 0))),
          crucibles: Math.max(0, Math.round(Number(wb.crucibles || 0))),
        }
      : null;

  return {
    version: 1,
    syncedAt,
    totalScore,
    aggregateScore,
    breakdown,
    tiers,
    unlocks,
    earnedCount: earnedMilestones.length,
    activityMilestones,
    earnedMilestones,
    unearnedSecretHints,
    winBreakdown,
  };
}

/**
 * Picks the next unearned milestone per activity measure, sorted by highest completion %.
 */
function pickClosestMilestones(
  milestones: CivitaiCreatorMilestoneItem[],
  limit = 6
): CivitaiCreatorMilestoneItem[] {
  const nextByMeasure = new Map<string, CivitaiCreatorMilestoneItem>();
  const sorted = [...milestones].sort((a, b) => (a.threshold ?? 0) - (b.threshold ?? 0));

  for (const m of sorted) {
    if (m.earned || m.isSecret) continue;
    if (m.threshold === null || m.threshold <= 0) continue;
    const bucket = m.measure || m.key;
    if (!nextByMeasure.has(bucket)) {
      nextByMeasure.set(bucket, m);
    }
  }

  return Array.from(nextByMeasure.values())
    .sort((a, b) => {
      const ratioA = a.threshold && a.current !== null ? a.current / a.threshold : 0;
      const ratioB = b.threshold && b.current !== null ? b.current / b.threshold : 0;
      return ratioB - ratioA || (a.threshold ?? 0) - (b.threshold ?? 0);
    })
    .slice(0, limit);
}

function computeBreakdownDelta(
  latest: CivitaiCreatorScoreBreakdown | null,
  baseline: CivitaiCreatorScoreBreakdown | null
): Partial<CivitaiCreatorScoreBreakdown> | null {
  if (!latest || !baseline) return null;
  const delta: Partial<CivitaiCreatorScoreBreakdown> = {};
  let hasDiff = false;
  for (const key of BREAKDOWN_KEYS) {
    const diff = latest[key] - baseline[key];
    delta[key] = diff;
    if (diff !== 0) hasDiff = true;
  }
  return hasDiff ? delta : null;
}

function readStoredJourneyMeta(): StoredCreatorJourneyPayload | null {
  try {
    const row = db
      .prepare(`SELECT meta_json FROM civitai_telemetry_collector_state WHERE source_key = 'creator_score'`)
      .get() as { meta_json: string | null } | undefined;
    if (!row?.meta_json) return null;
    const parsed = JSON.parse(row.meta_json) as { journey?: StoredCreatorJourneyPayload };
    if (parsed?.journey && parsed.journey.version === 1) {
      return parsed.journey;
    }
    return null;
  } catch {
    return null;
  }
}

interface ScoreSnapshotRow {
  captured_at: string;
  total_score: number;
  scores_json: string | null;
}

function mapScoreHistoryRow(row: ScoreSnapshotRow): CivitaiCreatorScoreHistoryPoint {
  let breakdown: CivitaiCreatorScoreBreakdown | null = null;
  if (row.scores_json) {
    try {
      breakdown = extractCreatorScoreBreakdown(JSON.parse(row.scores_json));
    } catch {
      // ignore malformed snapshot JSON
    }
  }
  const capturedAt = String(row.captured_at || '');
  return {
    date: capturedAt.slice(0, 10),
    capturedAt,
    totalScore: Number(row.total_score || 0),
    breakdown,
  };
}

/**
 * Reads daily deduplicated Creator Score snapshots for the active window, keeping the
 * latest snapshot per calendar day plus the single prior snapshot before cutoffIso as baseline.
 */
function readScoreHistorySeries(cutoffIso: string): {
  history: CivitaiCreatorScoreHistoryPoint[];
  historyBaseline: CivitaiCreatorScoreHistoryPoint | null;
} {
  const rows = db
    .prepare(
      `SELECT captured_at, total_score, scores_json
       FROM civitai_creator_score_snapshots
       WHERE captured_at >= ?
       ORDER BY captured_at ASC, id ASC`
    )
    .all(cutoffIso) as ScoreSnapshotRow[];

  const byDay = new Map<string, CivitaiCreatorScoreHistoryPoint>();
  for (const row of rows) {
    const point = mapScoreHistoryRow(row);
    if (point.date) {
      byDay.set(point.date, point);
    }
  }

  const baselineRow = db
    .prepare(
      `SELECT captured_at, total_score, scores_json
       FROM civitai_creator_score_snapshots
       WHERE captured_at < ?
       ORDER BY captured_at DESC, id DESC
       LIMIT 1`
    )
    .get(cutoffIso) as ScoreSnapshotRow | undefined;

  return {
    history: Array.from(byDay.values()),
    historyBaseline: baselineRow ? mapScoreHistoryRow(baselineRow) : null,
  };
}

/**
 * Builds the Creator Score breakdown, tier ladder progress, upcoming unlocks, and
 * closest/earned milestones from local SQLite snapshots + cached journey state.
 */
export function readCreatorJourneyDigest(cutoffIso: string): CivitaiCreatorJourneyDigest | null {
  const latestSnap = db
    .prepare(
      `SELECT captured_at, total_score, achieved_count, scores_json
       FROM civitai_creator_score_snapshots
       ORDER BY captured_at DESC, id DESC LIMIT 1`
    )
    .get() as
    | { captured_at: string; total_score: number; achieved_count: number; scores_json: string | null }
    | undefined;

  const stored = readStoredJourneyMeta();
  if (!latestSnap && !stored) return null;

  const baselineSnap =
    (db
      .prepare(
        `SELECT scores_json FROM civitai_creator_score_snapshots
         WHERE captured_at <= ? AND scores_json IS NOT NULL
         ORDER BY captured_at DESC, id DESC LIMIT 1`
      )
      .get(cutoffIso) as { scores_json: string | null } | undefined) ??
    (db
      .prepare(
        `SELECT scores_json FROM civitai_creator_score_snapshots
         WHERE scores_json IS NOT NULL
         ORDER BY captured_at ASC, id ASC LIMIT 1`
      )
      .get() as { scores_json: string | null } | undefined);

  let latestBreakdown: CivitaiCreatorScoreBreakdown | null = stored?.breakdown ?? null;
  let aggregateFromSnap: number | null = null;
  if (latestSnap?.scores_json) {
    try {
      const parsedScores = JSON.parse(latestSnap.scores_json) as Record<string, unknown>;
      latestBreakdown = extractCreatorScoreBreakdown(parsedScores) ?? latestBreakdown;
      aggregateFromSnap = toFiniteNum(parsedScores.aggregate);
    } catch {
      // ignore malformed snapshot JSON
    }
  }

  let baselineBreakdown: CivitaiCreatorScoreBreakdown | null = null;
  if (baselineSnap?.scores_json) {
    try {
      baselineBreakdown = extractCreatorScoreBreakdown(JSON.parse(baselineSnap.scores_json));
    } catch {
      // ignore malformed baseline JSON
    }
  }

  const totalScore = latestSnap ? Number(latestSnap.total_score) : stored?.totalScore ?? 0;
  const aggregateScore = Math.max(
    totalScore,
    Math.round(aggregateFromSnap ?? stored?.aggregateScore ?? totalScore)
  );

  const tiers = (stored?.tiers ?? []).map((t) => ({
    ...t,
    earned: t.earned || totalScore >= t.threshold,
  }));
  const earnedTiers = tiers.filter((t) => t.earned && !t.key.startsWith('hidden:'));
  const currentTier = earnedTiers.length > 0 ? earnedTiers[earnedTiers.length - 1] : null;
  const nextTier = tiers.find((t) => !t.earned && !t.key.startsWith('hidden:')) ?? null;

  const pendingUnlocks = (stored?.unlocks ?? []).filter((u) => {
    const score = u.scoreKind === 'aggregate' ? aggregateScore : totalScore;
    return score < u.minScore;
  });
  const minPendingScore =
    pendingUnlocks.length > 0 ? Math.min(...pendingUnlocks.map((u) => u.minScore)) : null;
  const nextUnlocks =
    minPendingScore !== null
      ? pendingUnlocks.filter((u) => u.minScore === minPendingScore)
      : [];

  const { history, historyBaseline } = readScoreHistorySeries(cutoffIso);

  return {
    totalScore,
    aggregateScore,
    breakdown: latestBreakdown,
    breakdownDelta: computeBreakdownDelta(latestBreakdown, baselineBreakdown),
    history,
    historyBaseline,
    currentTier,
    nextTier,
    tiers,
    nextUnlocks,
    earnedCount: stored?.earnedCount ?? Number(latestSnap?.achieved_count ?? 0),
    closestMilestones: stored ? pickClosestMilestones(stored.activityMilestones, 6) : [],
    earnedMilestones: stored?.earnedMilestones ?? [],
    unearnedSecretHints: stored?.unearnedSecretHints ?? [],
    winBreakdown: stored?.winBreakdown ?? null,
    hasFullJourneyData: Boolean(stored),
    syncedAt: stored?.syncedAt ?? latestSnap?.captured_at ?? null,
  };
}

/**
 * Lightweight SQLite lookup for the Profile Sidebar (`Creator Score` + current tier name).
 */
export function readLatestCreatorScoreSummary(): {
  score: number | null;
  tierName: string | null;
  tierAccent: string | null;
} {
  try {
    const latestSnap = db
      .prepare(
        `SELECT total_score FROM civitai_creator_score_snapshots
         ORDER BY captured_at DESC, id DESC LIMIT 1`
      )
      .get() as { total_score: number } | undefined;
    const stored = readStoredJourneyMeta();
    const score = latestSnap ? Number(latestSnap.total_score) : stored?.totalScore ?? null;
    if (score === null) return { score: null, tierName: null, tierAccent: null };

    const earnedTiers = (stored?.tiers ?? []).filter(
      (t) => (t.earned || score >= t.threshold) && !t.key.startsWith('hidden:')
    );
    const currentTier = earnedTiers.length > 0 ? earnedTiers[earnedTiers.length - 1] : null;
    return {
      score,
      tierName: currentTier?.name ?? null,
      tierAccent: currentTier?.accent ?? null,
    };
  } catch {
    return { score: null, tierName: null, tierAccent: null };
  }
}
