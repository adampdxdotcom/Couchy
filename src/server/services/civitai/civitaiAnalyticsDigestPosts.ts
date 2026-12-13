import { db } from '../../db.ts';
import type {
  CivitaiDigestCommentSample,
  CivitaiDigestFormatBreakdown,
  CivitaiDigestGroupStat,
  CivitaiDigestPostLiftEvent,
  CivitaiDigestPostSummary,
  CivitaiDigestTagCorrelation,
} from '../../../shared/civitaiAnalyticsDigestTypes.ts';
import type { ModelMetadataLookup } from './civitaiAnalyticsDigestModels.ts';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAY_MS = 86_400_000;

function parseUtcMs(raw: string | null | undefined): number {
  if (!raw || !String(raw).trim()) return 0;
  const s = String(raw).trim();
  const normalized = s.includes('T') ? (s.endsWith('Z') ? s : `${s}Z`) : `${s.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : 0;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function stripHtml(raw: string): string {
  return raw
    .replace(/<\/?(?:p|div|br|li|blockquote|h[1-6])[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseJsonArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

interface InternalPostRecord extends CivitaiDigestPostSummary {
  linkedModelIds: string[];
}

/**
 * Loads published Civitai account posts enriched with local draft titles, visual tags,
 * per-post momentum deltas, and opportunistic image view counts.
 */
function loadEnrichedPosts(params: {
  cutoffIso: string;
  modelIdFilter: string | null;
  modelIdByVersionId: Map<string, string>;
}): InternalPostRecord[] {
  const { cutoffIso, modelIdFilter, modelIdByVersionId } = params;

  const accountRows = db
    .prepare(
      `SELECT civitai_post_id, domain, primary_image_id, published_url, thumbnail_url,
              image_count, reaction_count, heart_count, like_count, laugh_count, cry_count,
              comment_count, model_version_ids_json, post_created_at
       FROM civitai_account_posts
       ORDER BY COALESCE(post_created_at, stats_synced_at) DESC`
    )
    .all() as Array<{
    civitai_post_id: number;
    domain: string;
    primary_image_id: number | null;
    published_url: string;
    thumbnail_url: string | null;
    image_count: number;
    reaction_count: number;
    heart_count: number;
    like_count: number;
    laugh_count: number;
    cry_count: number;
    comment_count: number;
    model_version_ids_json: string | null;
    post_created_at: string | null;
  }>;

  // Map local drafts by civitai_post_id to recover titles, image hashes, and linked model_version_id
  const draftRows = db
    .prepare(
      `SELECT civitai_post_id, title, image_content_hash, model_version_id
       FROM image_civitai_drafts
       WHERE status = 'published'`
    )
    .all() as Array<{
    civitai_post_id: number;
    title: string | null;
    image_content_hash: string;
    model_version_id: number | null;
  }>;

  const titleByPost = new Map<number, string>();
  const hashesByPost = new Map<number, Set<string>>();
  const draftVerByPost = new Map<number, Set<string>>();
  const draftPostIds = new Set<number>();

  for (const d of draftRows) {
    const pid = Number(d.civitai_post_id);
    draftPostIds.add(pid);
    if (d.title && d.title.trim() && !titleByPost.has(pid)) {
      titleByPost.set(pid, d.title.trim());
    }
    if (d.image_content_hash) {
      const set = hashesByPost.get(pid) || new Set<string>();
      set.add(d.image_content_hash);
      hashesByPost.set(pid, set);
    }
    if (d.model_version_id) {
      const vset = draftVerByPost.get(pid) || new Set<string>();
      vset.add(String(d.model_version_id));
      draftVerByPost.set(pid, vset);
    }
  }

  // Batch-load WD-ViT visual tags for all hashes belonging to published posts
  const allHashes = Array.from(new Set(draftRows.map((d) => d.image_content_hash).filter(Boolean)));
  const tagsByHash = new Map<string, string[]>();
  if (allHashes.length > 0) {
    const tagRows = db
      .prepare(
        `SELECT image_content_hash, tag
         FROM image_visual_tags
         WHERE confidence >= 0.45
         ORDER BY confidence DESC`
      )
      .all() as Array<{ image_content_hash: string; tag: string }>;
    const hashSet = new Set(allHashes);
    for (const tr of tagRows) {
      if (!hashSet.has(tr.image_content_hash)) continue;
      const list = tagsByHash.get(tr.image_content_hash) || [];
      if (list.length < 12) {
        list.push(tr.tag.toLowerCase().trim());
        tagsByHash.set(tr.image_content_hash, list);
      }
    }
  }

  // Latest view counts per image ID from opportunistic engagement snapshots
  const latestViewsByImage = new Map<number, { viewsAll: number | null; views30d: number | null }>();
  const viewRows = db
    .prepare(
      `SELECT e.entity_id, e.views_all, e.views_30d
       FROM civitai_engagement_snapshots e
       JOIN (
         SELECT entity_id, MAX(id) AS max_id
         FROM civitai_engagement_snapshots
         WHERE entity_type IN ('image', 'video')
         GROUP BY entity_id
       ) latest ON latest.max_id = e.id`
    )
    .all() as Array<{ entity_id: number; views_all: number | null; views_30d: number | null }>;
  for (const vr of viewRows) {
    latestViewsByImage.set(Number(vr.entity_id), {
      viewsAll: vr.views_all !== null ? Number(vr.views_all) : null,
      views30d: vr.views_30d !== null ? Number(vr.views_30d) : null,
    });
  }

  // Baseline reactions per post from civitai_post_metric_snapshots for window delta
  const basePostBeforeStmt = db.prepare(
    `SELECT reaction_count FROM civitai_post_metric_snapshots
     WHERE civitai_post_id = ? AND captured_at <= ?
     ORDER BY captured_at DESC, id DESC LIMIT 1`
  );
  const basePostEarliestStmt = db.prepare(
    `SELECT reaction_count FROM civitai_post_metric_snapshots
     WHERE civitai_post_id = ?
     ORDER BY captured_at ASC, id ASC LIMIT 1`
  );

  const posts: InternalPostRecord[] = [];

  for (const row of accountRows) {
    const pid = Number(row.civitai_post_id);
    const verIds = new Set<string>([
      ...parseJsonArray<string | number>(row.model_version_ids_json).map((v) => String(v).trim()),
      ...(draftVerByPost.get(pid) ? Array.from(draftVerByPost.get(pid)!) : []),
    ]);

    const linkedModelIds = Array.from(
      new Set(
        Array.from(verIds)
          .map((vid) => modelIdByVersionId.get(vid))
          .filter((mid): mid is string => Boolean(mid))
      )
    );

    if (modelIdFilter && !linkedModelIds.includes(modelIdFilter)) {
      continue;
    }

    const baseSnap =
      (basePostBeforeStmt.get(pid, cutoffIso) as { reaction_count: number } | undefined) ??
      (basePostEarliestStmt.get(pid) as { reaction_count: number } | undefined);
    const reactionCount = Number(row.reaction_count || 0);
    const reactionDeltaWindow = baseSnap
      ? Math.max(0, reactionCount - Number(baseSnap.reaction_count || 0))
      : 0;

    // Collect deduplicated top visual tags across images in this post
    const tagSet = new Set<string>();
    for (const h of hashesByPost.get(pid) || []) {
      for (const t of tagsByHash.get(h) || []) {
        if (t && tagSet.size < 10) tagSet.add(t);
      }
    }

    const viewHit = row.primary_image_id ? latestViewsByImage.get(Number(row.primary_image_id)) : undefined;
    const viewsAll = viewHit?.viewsAll ?? null;
    const viewsWindow = viewHit?.views30d ?? null;
    const engagementRate =
      viewsAll !== null && viewsAll > 0 ? Math.round((reactionCount / viewsAll) * 10000) / 10000 : null;

    const imageCount = Math.max(1, Number(row.image_count || 1));
    // Model release showcases link directly to a model version outside Image Inspector drafts
    const isModelShowcase =
      linkedModelIds.length > 0 && !draftPostIds.has(pid) && imageCount >= 2;

    posts.push({
      postId: pid,
      title: titleByPost.get(pid) ?? null,
      domain: row.domain || 'civitai.com',
      imageCount,
      isModelShowcase,
      publishedUrl: row.published_url,
      thumbnailUrl: row.thumbnail_url ?? null,
      postCreatedAt: row.post_created_at ?? null,
      reactionCount,
      reactionsPerImage: round1(reactionCount / imageCount),
      heartCount: Number(row.heart_count || 0),
      likeCount: Number(row.like_count || 0),
      laughCount: Number(row.laugh_count || 0),
      cryCount: Number(row.cry_count || 0),
      commentCount: Number(row.comment_count || 0),
      reactionDeltaWindow,
      viewsAll,
      viewsWindow,
      engagementRate,
      topVisualTags: Array.from(tagSet),
      linkedModelIds,
    });
  }

  return posts;
}

/**
 * Estimates 48h model download velocity lift after linked photo posts using local snapshots.
 * Excludes posts within a model's initial 7-day launch window to avoid mistaking natural
 * post-launch decay for negative post lift.
 */
function computePostToDownloadLift(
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
 * Extracts concise recent user comment excerpts from locally cached model & post comments.
 */
function loadRecentCommentExcerpts(
  modelIdFilter: string | null,
  lookup: Map<string, ModelMetadataLookup>
): CivitaiDigestCommentSample[] {
  const samples: Array<CivitaiDigestCommentSample & { sortMs: number }> = [];

  const modelRows = db
    .prepare(
      `SELECT civitai_id, civitai_comments_json
       FROM models
       WHERE civitai_comments_json IS NOT NULL
         ${modelIdFilter ? 'AND civitai_id = ?' : ''}`
    )
    .all(...(modelIdFilter ? [modelIdFilter] : [])) as Array<{
    civitai_id: string;
    civitai_comments_json: string;
  }>;

  for (const mr of modelRows) {
    const entityName = lookup.get(String(mr.civitai_id))?.name || `Model #${mr.civitai_id}`;
    for (const c of parseJsonArray<any>(mr.civitai_comments_json)) {
      const text = stripHtml(String(c?.content || c?.text || ''));
      if (!text) continue;
      samples.push({
        entityType: 'model',
        entityName,
        author: String(c?.username || c?.author || 'User'),
        createdAt: c?.createdAt ?? null,
        excerpt: text.length > 180 ? `${text.slice(0, 177)}...` : text,
        sortMs: parseUtcMs(c?.createdAt),
      });
    }
  }

  if (!modelIdFilter) {
    const postRows = db
      .prepare(
        `SELECT civitai_post_id, comments_json
         FROM civitai_account_posts
         WHERE comments_json IS NOT NULL
         ORDER BY COALESCE(post_created_at, stats_synced_at) DESC
         LIMIT 25`
      )
      .all() as Array<{ civitai_post_id: number; comments_json: string }>;

    for (const pr of postRows) {
      for (const c of parseJsonArray<any>(pr.comments_json)) {
        const text = stripHtml(String(c?.content || c?.text || ''));
        if (!text) continue;
        samples.push({
          entityType: 'post',
          entityName: `Post #${pr.civitai_post_id}`,
          author: String(c?.username || c?.author || 'User'),
          createdAt: c?.createdAt ?? null,
          excerpt: text.length > 180 ? `${text.slice(0, 177)}...` : text,
          sortMs: parseUtcMs(c?.createdAt),
        });
      }
    }
  }

  return samples
    .sort((a, b) => b.sortMs - a.sortMs)
    .slice(0, 15)
    .map(({ sortMs: _s, ...rest }) => rest);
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
