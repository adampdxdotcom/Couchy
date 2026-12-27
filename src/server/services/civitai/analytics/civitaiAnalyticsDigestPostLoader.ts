import { db } from '../../../db.ts';
import type {
  CivitaiDigestCommentSample,
  CivitaiDigestPostSummary,
} from '../../../../shared/civitaiAnalyticsDigestTypes.ts';
import type { ModelMetadataLookup } from './civitaiAnalyticsDigestModels.ts';
import {
  parseUtcMs,
  round1,
  safeParseJsonArray as parseJsonArray,
  stripHtml,
} from '../core/civitaiParseUtils.ts';

export interface InternalPostRecord extends CivitaiDigestPostSummary {
  linkedModelIds: string[];
}

/**
 * Loads published Civitai account posts enriched with local draft titles, visual tags,
 * per-post momentum deltas, and opportunistic image view counts.
 */
export function loadEnrichedPosts(params: {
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

    const viewHit = row.primary_image_id
      ? latestViewsByImage.get(Number(row.primary_image_id))
      : undefined;
    const viewsAll = viewHit?.viewsAll ?? null;
    const viewsWindow = viewHit?.views30d ?? null;
    const engagementRate =
      viewsAll !== null && viewsAll > 0
        ? Math.round((reactionCount / viewsAll) * 10000) / 10000
        : null;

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
 * Extracts concise recent user comment excerpts from locally cached model & post comments.
 */
export function loadRecentCommentExcerpts(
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
