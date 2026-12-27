import { db } from '../../../db.ts';
import type { CivitaiDigestPostLiftEvent } from '../../../../shared/civitaiAnalyticsDigestTypes.ts';
import type { ModelMetadataLookup } from './civitaiAnalyticsDigestModels.ts';
import type { InternalPostRecord } from './civitaiAnalyticsDigestPostLoader.ts';
import { parseUtcMs, round1 } from '../core/civitaiParseUtils.ts';

const DAY_MS = 86_400_000;

/**
 * Estimates 48h model download velocity lift after linked photo posts using local snapshots.
 * Excludes posts within a model's initial 7-day launch window to avoid mistaking natural
 * post-launch decay for negative post lift.
 */
export function computePostToDownloadLift(
  posts: InternalPostRecord[],
  lookup: Map<string, ModelMetadataLookup>
): {
  sampleCount: number;
  excludedLaunchDecayCount: number;
  avgLiftPercent: number | null;
  events: CivitaiDigestPostLiftEvent[];
} {
  const events: CivitaiDigestPostLiftEvent[] = [];
  let excludedLaunchDecayCount = 0;
  const snapCache = new Map<string, Array<{ ms: number; dl: number }>>();

  // Track earliest showcase post per model as an indicator of model release date
  const earliestShowcaseMsByModel = new Map<string, number>();
  for (const post of posts) {
    if (!post.isModelShowcase) continue;
    const ms = parseUtcMs(post.postCreatedAt);
    if (!ms) continue;
    for (const mid of post.linkedModelIds) {
      const prev = earliestShowcaseMsByModel.get(mid);
      if (!prev || ms < prev) earliestShowcaseMsByModel.set(mid, ms);
    }
  }

  const getModelSeries = (modelId: string) => {
    const cached = snapCache.get(modelId);
    if (cached) return cached;
    const rows = db
      .prepare(
        `SELECT captured_at, download_count
         FROM civitai_model_metric_snapshots
         WHERE civitai_model_id = ?
         ORDER BY captured_at ASC, id ASC`
      )
      .all(modelId) as Array<{ captured_at: string; download_count: number }>;
    const parsed = rows
      .map((r) => ({ ms: parseUtcMs(r.captured_at), dl: Number(r.download_count || 0) }))
      .filter((r) => r.ms > 0);
    snapCache.set(modelId, parsed);
    return parsed;
  };

  for (const post of posts) {
    const postMs = parseUtcMs(post.postCreatedAt);
    if (!postMs || post.linkedModelIds.length === 0) continue;

    for (const modelId of post.linkedModelIds) {
      const series = getModelSeries(modelId);
      if (series.length < 3) continue;

      // Require snapshots spanning at least 12h before and 12h after the post
      const preSnaps = series.filter((s) => s.ms >= postMs - 7 * DAY_MS && s.ms <= postMs);
      const postSnaps = series.filter((s) => s.ms >= postMs && s.ms <= postMs + 2 * DAY_MS);
      if (preSnaps.length < 2 || postSnaps.length < 2) continue;

      const preFirst = preSnaps[0];
      const preLast = preSnaps[preSnaps.length - 1];
      const preDays = (preLast.ms - preFirst.ms) / DAY_MS;
      if (preDays < 0.5) continue;

      const postFirst = postSnaps[0];
      const postLast = postSnaps[postSnaps.length - 1];
      const postDays = (postLast.ms - postFirst.ms) / DAY_MS;
      if (postDays < 0.5) continue;

      // Guard against post-launch decay: if model first appeared near 0 downloads or had its
      // initial showcase < 7 days before this post, skip to avoid false negative lift
      const firstSnap = series[0];
      const showcaseMs = earliestShowcaseMsByModel.get(modelId);
      const trackedFromLaunch = firstSnap.dl <= 40 && postMs - firstSnap.ms < 7 * DAY_MS;
      const withinShowcaseLaunch = showcaseMs !== undefined && postMs - showcaseMs < 7 * DAY_MS;
      if (trackedFromLaunch || withinShowcaseLaunch) {
        excludedLaunchDecayCount += 1;
        continue;
      }

      const baselineDaily = Math.max(0, (preLast.dl - preFirst.dl) / preDays);
      const post48hDaily = Math.max(0, (postLast.dl - postFirst.dl) / postDays);
      const liftPercent =
        baselineDaily >= 0.5
          ? Math.round(((post48hDaily - baselineDaily) / baselineDaily) * 100)
          : null;

      events.push({
        postId: post.postId,
        postTitle: post.title,
        postCreatedAt: post.postCreatedAt!,
        civitaiModelId: modelId,
        modelName: lookup.get(modelId)?.name || `Model #${modelId}`,
        postReactions: post.reactionCount,
        baselineDailyDownloads: round1(baselineDaily),
        post48hDailyDownloads: round1(post48hDaily),
        liftPercent,
      });
    }
  }

  events.sort((a, b) => (b.liftPercent ?? -9999) - (a.liftPercent ?? -9999));
  const validLifts = events.map((e) => e.liftPercent).filter((v): v is number => v !== null);
  const avgLiftPercent =
    validLifts.length > 0
      ? Math.round(validLifts.reduce((s, v) => s + v, 0) / validLifts.length)
      : null;

  return {
    sampleCount: events.length,
    excludedLaunchDecayCount,
    avgLiftPercent,
    events: events.slice(0, 12),
  };
}
