import type {
  CivitaiDigestCommentSample,
  CivitaiDigestFormatBreakdown,
  CivitaiDigestGroupStat,
  CivitaiDigestPostLiftEvent,
  CivitaiDigestPostSummary,
  CivitaiDigestTagCorrelation,
} from '../../../../shared/civitaiAnalyticsDigestTypes.ts';
import type { ModelMetadataLookup } from './civitaiAnalyticsDigestModels.ts';
import {
  loadEnrichedPosts,
  loadRecentCommentExcerpts,
  type InternalPostRecord,
} from './civitaiAnalyticsDigestPostLoader.ts';
import { computePostToDownloadLift } from './civitaiAnalyticsDigestPostLift.ts';
import { parseUtcMs, round1 } from '../core/civitaiParseUtils.ts';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

interface GroupAccumulator {
  label: string;
  reactions: number[];
  reactionsPerImage: number[];
  imageCounts: number[];
  comments: number[];
}

function summarizeGroups(groups: Map<string, GroupAccumulator>): CivitaiDigestGroupStat[] {
  return Array.from(groups.entries()).map(([key, g]) => {
    const n = g.reactions.length;
    return {
      key,
      label: g.label,
      postCount: n,
      avgImageCount: n > 0 ? round1(g.imageCounts.reduce((s, v) => s + v, 0) / n) : 0,
      avgReactions: n > 0 ? round1(g.reactions.reduce((s, v) => s + v, 0) / n) : 0,
      avgReactionsPerImage:
        n > 0 ? round1(g.reactionsPerImage.reduce((s, v) => s + v, 0) / n) : 0,
      avgComments: n > 0 ? round1(g.comments.reduce((s, v) => s + v, 0) / n) : 0,
    };
  });
}

/**
 * Computes post rankings, visual tag correlations, format/timing breakdown, 48h download lift,
 * and recent comment excerpts for the analytics digest.
 */
export function computePostsAndCorrelationsDigest(params: {
  cutoffIso: string;
  modelIdFilter: string | null;
  lookup: Map<string, ModelMetadataLookup>;
  modelIdByVersionId: Map<string, string>;
}): {
  topPosts: CivitaiDigestPostSummary[];
  bottomPosts: CivitaiDigestPostSummary[];
  tagCorrelations: CivitaiDigestTagCorrelation[];
  postToDownloadLift: {
    sampleCount: number;
    excludedLaunchDecayCount: number;
    avgLiftPercent: number | null;
    events: CivitaiDigestPostLiftEvent[];
  };
  formatBreakdown: CivitaiDigestFormatBreakdown;
  recentComments: CivitaiDigestCommentSample[];
  earliestShowcaseMsByModel: Map<string, number>;
  curatedMultiStack: { postCount: number; avgReactionsPerImage: number };
  largeMultiStack: { postCount: number; avgReactionsPerImage: number };
} {
  const posts = loadEnrichedPosts({
    cutoffIso: params.cutoffIso,
    modelIdFilter: params.modelIdFilter,
    modelIdByVersionId: params.modelIdByVersionId,
  });

  const sortedByReactions = [...posts].sort(
    (a, b) => b.reactionCount - a.reactionCount || b.commentCount - a.commentCount
  );
  const stripInternal = ({ linkedModelIds: _l, ...rest }: InternalPostRecord) => rest;
  const topPosts = sortedByReactions.slice(0, 8).map(stripInternal);
  const bottomPosts =
    sortedByReactions.length > 8
      ? sortedByReactions.slice(-5).reverse().map(stripInternal)
      : [];

  // Visual tag correlations normalized per-image (only tags seen on >= 2 published posts)
  const taggedPosts = posts.filter((p) => p.topVisualTags.length > 0);
  const taggedBaselinePerImg =
    taggedPosts.length > 0
      ? taggedPosts.reduce((s, p) => s + p.reactionsPerImage, 0) / taggedPosts.length
      : 0;
  const statsByTag = new Map<string, { totals: number[]; perImage: number[] }>();
  for (const p of taggedPosts) {
    for (const tag of p.topVisualTags) {
      const entry = statsByTag.get(tag) || { totals: [], perImage: [] };
      entry.totals.push(p.reactionCount);
      entry.perImage.push(p.reactionsPerImage);
      statsByTag.set(tag, entry);
    }
  }

  const tagCorrelations: CivitaiDigestTagCorrelation[] = Array.from(statsByTag.entries())
    .filter(([, entry]) => entry.totals.length >= 2)
    .map(([tag, entry]) => {
      const avg = entry.totals.reduce((s, v) => s + v, 0) / entry.totals.length;
      const avgPerImg = entry.perImage.reduce((s, v) => s + v, 0) / entry.perImage.length;
      return {
        tag,
        postCount: entry.totals.length,
        avgReactions: round1(avg),
        avgReactionsPerImage: round1(avgPerImg),
        medianReactions: round1(median(entry.totals)),
        baselineMultiple:
          taggedBaselinePerImg > 0 ? Math.round((avgPerImg / taggedBaselinePerImg) * 100) / 100 : 1,
      };
    })
    .sort((a, b) => b.avgReactionsPerImage - a.avgReactionsPerImage || b.postCount - a.postCount)
    .slice(0, 15);

  // Format & timing breakdowns with per-image normalization
  const domainGroups = new Map<string, GroupAccumulator>();
  const stackGroups = new Map<string, GroupAccumulator>();
  const postTypeGroups = new Map<string, GroupAccumulator>();
  const dayGroups = new Map<string, GroupAccumulator>();

  const pushToGroup = (
    map: Map<string, GroupAccumulator>,
    key: string,
    label: string,
    p: InternalPostRecord
  ) => {
    const g = map.get(key) || {
      label,
      reactions: [],
      reactionsPerImage: [],
      imageCounts: [],
      comments: [],
    };
    g.reactions.push(p.reactionCount);
    g.reactionsPerImage.push(p.reactionsPerImage);
    g.imageCounts.push(p.imageCount);
    g.comments.push(p.commentCount);
    map.set(key, g);
  };

  for (let i = 0; i < 7; i++) {
    dayGroups.set(String(i), {
      label: DAY_NAMES[i],
      reactions: [],
      reactionsPerImage: [],
      imageCounts: [],
      comments: [],
    });
  }

  for (const p of posts) {
    const domKey = p.domain === 'civitai.red' ? 'civitai.red' : 'civitai.com';
    pushToGroup(domainGroups, domKey, domKey, p);

    const stackKey = p.imageCount > 1 ? 'multi' : 'single';
    pushToGroup(
      stackGroups,
      stackKey,
      stackKey === 'multi' ? 'Multi-Image Stack' : 'Single Image',
      p
    );

    const typeKey = p.isModelShowcase ? 'showcase' : 'standalone';
    pushToGroup(
      postTypeGroups,
      typeKey,
      typeKey === 'showcase' ? 'Model Showcase' : 'Standalone Post',
      p
    );

    const ms = parseUtcMs(p.postCreatedAt);
    if (ms > 0) {
      const dow = String(new Date(ms).getUTCDay());
      pushToGroup(dayGroups, dow, DAY_NAMES[Number(dow)], p);
    }
  }

  const overallAvgReactions =
    posts.length > 0 ? round1(posts.reduce((s, p) => s + p.reactionCount, 0) / posts.length) : 0;
  const overallAvgReactionsPerImage =
    posts.length > 0
      ? round1(posts.reduce((s, p) => s + p.reactionsPerImage, 0) / posts.length)
      : 0;

  // Track earliest showcase timestamp per model and curated (2-8) vs large (9+) stack averages
  const earliestShowcaseMsByModel = new Map<string, number>();
  const curatedMultiRpi: number[] = [];
  const largeMultiRpi: number[] = [];
  for (const p of posts) {
    if (p.imageCount >= 2 && p.imageCount <= 8) curatedMultiRpi.push(p.reactionsPerImage);
    else if (p.imageCount >= 9) largeMultiRpi.push(p.reactionsPerImage);

    if (p.isModelShowcase) {
      const ms = parseUtcMs(p.postCreatedAt);
      if (ms > 0) {
        for (const mid of p.linkedModelIds) {
          const prev = earliestShowcaseMsByModel.get(mid);
          if (!prev || ms < prev) earliestShowcaseMsByModel.set(mid, ms);
        }
      }
    }
  }

  return {
    topPosts,
    bottomPosts,
    tagCorrelations,
    postToDownloadLift: computePostToDownloadLift(posts, params.lookup),
    formatBreakdown: {
      overallAvgReactions,
      overallAvgReactionsPerImage,
      byDomain: summarizeGroups(domainGroups),
      byStackType: summarizeGroups(stackGroups),
      byPostType: summarizeGroups(postTypeGroups),
      byDayOfWeek: summarizeGroups(dayGroups).filter((d) => d.postCount > 0),
    },
    recentComments: loadRecentCommentExcerpts(params.modelIdFilter, params.lookup),
    earliestShowcaseMsByModel,
    curatedMultiStack: {
      postCount: curatedMultiRpi.length,
      avgReactionsPerImage:
        curatedMultiRpi.length > 0
          ? round1(curatedMultiRpi.reduce((s, v) => s + v, 0) / curatedMultiRpi.length)
          : 0,
    },
    largeMultiStack: {
      postCount: largeMultiRpi.length,
      avgReactionsPerImage:
        largeMultiRpi.length > 0
          ? round1(largeMultiRpi.reduce((s, v) => s + v, 0) / largeMultiRpi.length)
          : 0,
    },
  };
}
