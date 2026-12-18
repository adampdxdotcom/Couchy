import { db } from '../../db.ts';
import type {
  CivitaiAnalyticsDigestResponse,
  CivitaiDigestWindowDays,
} from '../../../shared/civitaiAnalyticsDigestTypes.ts';
import {
  buildModelMetadataLookup,
  computeModelDigestRows,
  computePortfolioDigest,
} from './civitaiAnalyticsDigestModels.ts';
import { computePostsAndCorrelationsDigest } from './civitaiAnalyticsDigestPosts.ts';
import { computeCivitaiStrategySignals } from './civitaiAnalyticsStrategySignals.ts';
import { readCreatorJourneyDigest } from './civitaiCreatorJourneyParser.ts';

const VALID_WINDOWS = new Set<CivitaiDigestWindowDays>([7, 30, 90, 365]);

export function normalizeDigestWindowDays(raw: unknown): CivitaiDigestWindowDays {
  const num = Number(raw);
  if (VALID_WINDOWS.has(num as CivitaiDigestWindowDays)) {
    return num as CivitaiDigestWindowDays;
  }
  return 30;
}

function parseUtcMs(raw: string | null | undefined): number {
  if (!raw || !String(raw).trim()) return 0;
  const s = String(raw).trim();
  const normalized = s.includes('T') ? (s.endsWith('Z') ? s : `${s}Z`) : `${s.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : 0;
}

/**
 * Builds a deterministic, purely local SQLite analytics digest summarizing model stickiness,
 * conversion ratios, post resonance, visual tag correlations, 48h photo-to-download lift,
 * Buzz/reach trends, and triggered Civitai growth strategy signals.
 */
export function buildCivitaiAnalyticsDigest(options?: {
  windowDays?: number;
  modelIdFilter?: string | null;
  nowIso?: string;
}): CivitaiAnalyticsDigestResponse {
  const windowDays = normalizeDigestWindowDays(options?.windowDays ?? 30);
  const modelIdFilter = options?.modelIdFilter?.trim() || null;
  const nowIso = options?.nowIso ?? new Date().toISOString();
  const nowMs = parseUtcMs(nowIso) || Date.now();
  const cutoffMs = nowMs - windowDays * 86_400_000;
  const cutoffIso = new Date(cutoffMs).toISOString();
  const cutoffDate = cutoffIso.slice(0, 10);

  const { byModelId, modelIdByVersionId } = buildModelMetadataLookup();

  const portfolio = computePortfolioDigest(windowDays, cutoffIso, cutoffDate);
  const postsPart = computePostsAndCorrelationsDigest({
    cutoffIso,
    modelIdFilter,
    lookup: byModelId,
    modelIdByVersionId,
  });
  const modelPublishedMsById = new Map<string, number>();
  const models = computeModelDigestRows({
    cutoffIso,
    cutoffDate,
    nowMs,
    modelIdFilter,
    lookup: byModelId,
    earliestShowcaseMsByModel: postsPart.earliestShowcaseMsByModel,
    modelPublishedMsOut: modelPublishedMsById,
  });

  const creatorJourney = readCreatorJourneyDigest(cutoffIso);
  const strategySignals = computeCivitaiStrategySignals({
    portfolio,
    models,
    formatBreakdown: postsPart.formatBreakdown,
    modelPublishedMsById,
    curatedMultiStack: postsPart.curatedMultiStack,
    largeMultiStack: postsPart.largeMultiStack,
    nowMs,
    creatorJourney,
  });

  // Coverage stats help both humans and the Local LLM gauge sample confidence
  const modelSnapRow = db
    .prepare(`SELECT COUNT(*) AS c, MIN(captured_at) AS firstAt FROM civitai_model_metric_snapshots`)
    .get() as { c: number; firstAt: string | null };
  const postSnapRow = db
    .prepare(`SELECT COUNT(*) AS c, MIN(captured_at) AS firstAt FROM civitai_post_metric_snapshots`)
    .get() as { c: number; firstAt: string | null };
  const verSnapRow = db
    .prepare(`SELECT COUNT(*) AS c FROM civitai_model_version_metric_snapshots`)
    .get() as { c: number };
  const buzzDaysRow = db
    .prepare(`SELECT COUNT(DISTINCT comp_date) AS c FROM civitai_buzz_compensation_daily`)
    .get() as { c: number };
  const viewsRow = db
    .prepare(
      `SELECT COUNT(*) AS c FROM civitai_engagement_snapshots
       WHERE views_all IS NOT NULL OR views_30d IS NOT NULL OR views_7d IS NOT NULL`
    )
    .get() as { c: number };

  const earliestCandidates = [parseUtcMs(modelSnapRow?.firstAt), parseUtcMs(postSnapRow?.firstAt)].filter(
    (ms) => ms > 0
  );
  const historyDays =
    earliestCandidates.length > 0
      ? Math.max(1, Math.round((nowMs - Math.min(...earliestCandidates)) / 86_400_000))
      : 0;

  return {
    generatedAt: nowIso,
    windowDays,
    modelIdFilter,
    dataCoverage: {
      historyDays,
      modelSnapshots: Number(modelSnapRow?.c || 0),
      postSnapshots: Number(postSnapRow?.c || 0),
      versionSnapshots: Number(verSnapRow?.c || 0),
      buzzCompDays: Number(buzzDaysRow?.c || 0),
      viewsActive: Number(viewsRow?.c || 0) > 0,
      modelsWithOnSiteGens: models.filter((m) => m.generationTotal > 0 || m.buzzCompWindow > 0).length,
    },
    portfolio,
    models,
    topPosts: postsPart.topPosts,
    bottomPosts: postsPart.bottomPosts,
    tagCorrelations: postsPart.tagCorrelations,
    postToDownloadLift: postsPart.postToDownloadLift,
    formatBreakdown: postsPart.formatBreakdown,
    recentComments: postsPart.recentComments,
    creatorJourney,
    strategySignals,
  };
}
