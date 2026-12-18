import { db } from '../../db.ts';
import { buildModelMetadataLookup } from './civitaiAnalyticsDigestModels.ts';
import { formatLocalDateYmd, parseUtcTimestampMs, resolveSafeTimeZone } from './civitaiAnalyticsTimeContext.ts';

export interface InsightsToolContext {
  nowIso: string;
  timeZone?: string | null;
}

interface CatalogPost {
  postId: number;
  title: string | null;
  domain: string;
  imageCount: number;
  isModelShowcase: boolean;
  postCreatedAt: string | null;
  postCreatedMs: number;
  localDate: string | null;
  statsSyncedAt: string | null;
  source: 'civitai_account_posts' | 'local_published_draft';
  reactionCount: number;
  reactionsPerImage: number;
  heartCount: number;
  likeCount: number;
  laughCount: number;
  cryCount: number;
  commentCount: number;
  viewsAll: number | null;
  civitaiNsfwLevel: number | null;
  characterNames: string[];
  characterAliases: string[];
  modelNames: string[];
  modelIds: string[];
  topVisualTags: string[];
  imageHashes: string[];
  commentsJson: string | null;
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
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

function stripHtml(raw: string): string {
  return raw
    .replace(/<\/?(?:p|div|br|li|blockquote|h[1-6])[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function inferDomainFromUrl(url: string | null | undefined): string {
  if (!url) return 'civitai.com';
  return url.toLowerCase().includes('civitai.red') ? 'civitai.red' : 'civitai.com';
}

/**
 * Loads the complete local catalog of published Civitai posts, combining `civitai_account_posts`
 * with any newly published `image_civitai_drafts` not yet synced back into `civitai_account_posts`.
 */
export function loadInsightsPostCatalog(timeZone: string): CatalogPost[] {
  const { byModelId, modelIdByVersionId } = buildModelMetadataLookup();

  const accountRows = db
    .prepare(
      `SELECT civitai_post_id, domain, primary_image_id, published_url, image_count,
              reaction_count, heart_count, like_count, laugh_count, cry_count,
              comment_count, comments_json, model_version_ids_json, post_created_at, stats_synced_at
       FROM civitai_account_posts
       ORDER BY COALESCE(post_created_at, stats_synced_at) DESC`
    )
    .all() as Array<Record<string, any>>;

  const draftRows = db
    .prepare(
      `SELECT civitai_post_id, title, image_content_hash, model_version_id, published_url,
              draft_url, created_at, scheduled_at, reaction_count, heart_count, like_count,
              laugh_count, cry_count, comment_count, comments_json, post_images_json,
              stats_synced_at, civitai_nsfw_level
       FROM image_civitai_drafts
       WHERE status = 'published' AND civitai_post_id IS NOT NULL`
    )
    .all() as Array<Record<string, any>>;

  // Group local published drafts by civitai_post_id
  const draftsByPost = new Map<number, Array<Record<string, any>>>();
  const allHashes = new Set<string>();
  for (const d of draftRows) {
    const pid = Number(d.civitai_post_id);
    if (!Number.isFinite(pid) || pid <= 0) continue;
    const list = draftsByPost.get(pid) || [];
    list.push(d);
    draftsByPost.set(pid, list);
    if (d.image_content_hash) allHashes.add(String(d.image_content_hash));
  }

  // Batch-load confirmed character links + aliases for draft image hashes
  const charsByHash = new Map<string, Set<string>>();
  const aliasesByCharName = new Map<string, string[]>();
  const aliasRows = db
    .prepare(
      `SELECT c.name AS char_name, ca.alias
       FROM character_aliases ca
       JOIN characters c ON c.id = ca.character_id`
    )
    .all() as Array<{ char_name: string; alias: string }>;
  for (const ar of aliasRows) {
    const list = aliasesByCharName.get(ar.char_name) || [];
    list.push(ar.alias);
    aliasesByCharName.set(ar.char_name, list);
  }

  if (allHashes.size > 0) {
    const charRows = db
      .prepare(
        `SELECT ic.image_content_hash, c.name
         FROM image_characters ic
         JOIN characters c ON c.id = ic.character_id
         WHERE ic.status = 'confirmed'`
      )
      .all() as Array<{ image_content_hash: string; name: string }>;
    for (const cr of charRows) {
      if (!allHashes.has(cr.image_content_hash)) continue;
      const set = charsByHash.get(cr.image_content_hash) || new Set<string>();
      set.add(cr.name);
      charsByHash.set(cr.image_content_hash, set);
    }
  }

  // Batch-load WD-ViT visual tags for draft image hashes
  const tagsByHash = new Map<string, string[]>();
  if (allHashes.size > 0) {
    const tagRows = db
      .prepare(
        `SELECT image_content_hash, tag
         FROM image_visual_tags
         WHERE confidence >= 0.45
         ORDER BY confidence DESC`
      )
      .all() as Array<{ image_content_hash: string; tag: string }>;
    for (const tr of tagRows) {
      if (!allHashes.has(tr.image_content_hash)) continue;
      const list = tagsByHash.get(tr.image_content_hash) || [];
      if (list.length < 12) {
        list.push(tr.tag.toLowerCase().trim());
        tagsByHash.set(tr.image_content_hash, list);
      }
    }
  }

  // Latest view counts per image ID from opportunistic engagement snapshots
  const latestViewsByImage = new Map<number, number | null>();
  const viewRows = db
    .prepare(
      `SELECT e.entity_id, e.views_all
       FROM civitai_engagement_snapshots e
       JOIN (
         SELECT entity_id, MAX(id) AS max_id
         FROM civitai_engagement_snapshots
         WHERE entity_type IN ('image', 'video')
         GROUP BY entity_id
       ) latest ON latest.max_id = e.id`
    )
    .all() as Array<{ entity_id: number; views_all: number | null }>;
  for (const vr of viewRows) {
    latestViewsByImage.set(Number(vr.entity_id), vr.views_all !== null ? Number(vr.views_all) : null);
  }

  const buildEnrichment = (pid: number, extraVerIds: string[]) => {
    const drafts = draftsByPost.get(pid) || [];
    const hashes = Array.from(
      new Set(drafts.map((d) => String(d.image_content_hash || '')).filter(Boolean))
    );
    const title = drafts.map((d) => String(d.title || '').trim()).find(Boolean) || null;
    const nsfwLevel =
      drafts.map((d) => (d.civitai_nsfw_level != null ? Number(d.civitai_nsfw_level) : null)).find((v) => v !== null) ??
      null;

    const verIds = new Set<string>(extraVerIds.filter(Boolean));
    for (const d of drafts) {
      if (d.model_version_id) verIds.add(String(d.model_version_id));
    }

    const modelIds = Array.from(
      new Set(
        Array.from(verIds)
          .map((vid) => modelIdByVersionId.get(vid))
          .filter((mid): mid is string => Boolean(mid))
      )
    );

    const charSet = new Set<string>();
    const modelNames: string[] = [];
    for (const mid of modelIds) {
      const meta = byModelId.get(mid);
      if (meta?.name) modelNames.push(meta.name);
      if (meta?.characterName) charSet.add(meta.characterName);
    }
    for (const h of hashes) {
      for (const cname of charsByHash.get(h) || []) {
        charSet.add(cname);
      }
    }

    const characterNames = Array.from(charSet);
    const characterAliases = Array.from(
      new Set(characterNames.flatMap((name) => aliasesByCharName.get(name) || []))
    );

    const tagSet = new Set<string>();
    for (const h of hashes) {
      for (const t of tagsByHash.get(h) || []) {
        if (t && tagSet.size < 12) tagSet.add(t);
      }
    }

    return {
      drafts,
      hashes,
      title,
      nsfwLevel,
      modelIds,
      modelNames: Array.from(new Set(modelNames)),
      characterNames,
      characterAliases,
      topVisualTags: Array.from(tagSet),
    };
  };

  const catalog: CatalogPost[] = [];
  const seenPostIds = new Set<number>();

  for (const row of accountRows) {
    const pid = Number(row.civitai_post_id);
    if (!Number.isFinite(pid) || pid <= 0) continue;
    seenPostIds.add(pid);

    const verIds = parseJsonArray<string | number>(row.model_version_ids_json).map((v) => String(v).trim());
    const extra = buildEnrichment(pid, verIds);
    const imageCount = Math.max(1, Number(row.image_count || 1));
    const reactionCount = Number(row.reaction_count || 0);
    const postCreatedAt = row.post_created_at ? String(row.post_created_at) : null;
    const postCreatedMs = parseUtcTimestampMs(postCreatedAt || row.stats_synced_at);

    catalog.push({
      postId: pid,
      title: extra.title,
      domain: String(row.domain || 'civitai.com'),
      imageCount,
      isModelShowcase: extra.modelIds.length > 0 && extra.drafts.length === 0 && imageCount >= 2,
      postCreatedAt,
      postCreatedMs,
      localDate: formatLocalDateYmd(postCreatedAt || row.stats_synced_at, timeZone),
      statsSyncedAt: row.stats_synced_at ? String(row.stats_synced_at) : null,
      source: 'civitai_account_posts',
      reactionCount,
      reactionsPerImage: round1(reactionCount / imageCount),
      heartCount: Number(row.heart_count || 0),
      likeCount: Number(row.like_count || 0),
      laughCount: Number(row.laugh_count || 0),
      cryCount: Number(row.cry_count || 0),
      commentCount: Number(row.comment_count || 0),
      viewsAll: row.primary_image_id ? (latestViewsByImage.get(Number(row.primary_image_id)) ?? null) : null,
      civitaiNsfwLevel: extra.nsfwLevel,
      characterNames: extra.characterNames,
      characterAliases: extra.characterAliases,
      modelNames: extra.modelNames,
      modelIds: extra.modelIds,
      topVisualTags: extra.topVisualTags,
      imageHashes: extra.hashes,
      commentsJson: row.comments_json ? String(row.comments_json) : null,
    });
  }

  // Include locally published Couchy drafts not yet present in civitai_account_posts
  for (const [pid, drafts] of draftsByPost.entries()) {
    if (seenPostIds.has(pid)) continue;
    const primary = drafts[0];
    const extra = buildEnrichment(pid, []);
    const postImages = parseJsonArray<unknown>(primary.post_images_json);
    const imageCount = Math.max(1, postImages.length || extra.hashes.length || drafts.length);
    const reactionCount = Math.max(...drafts.map((d) => Number(d.reaction_count || 0)), 0);
    const postCreatedAt = String(primary.scheduled_at || primary.created_at || '');
    const postCreatedMs = parseUtcTimestampMs(postCreatedAt);

    catalog.push({
      postId: pid,
      title: extra.title,
      domain: inferDomainFromUrl(primary.published_url || primary.draft_url),
      imageCount,
      isModelShowcase: false,
      postCreatedAt: postCreatedAt || null,
      postCreatedMs,
      localDate: formatLocalDateYmd(postCreatedAt, timeZone),
      statsSyncedAt: primary.stats_synced_at ? String(primary.stats_synced_at) : null,
      source: 'local_published_draft',
      reactionCount,
      reactionsPerImage: round1(reactionCount / imageCount),
      heartCount: Math.max(...drafts.map((d) => Number(d.heart_count || 0)), 0),
      likeCount: Math.max(...drafts.map((d) => Number(d.like_count || 0)), 0),
      laughCount: Math.max(...drafts.map((d) => Number(d.laugh_count || 0)), 0),
      cryCount: Math.max(...drafts.map((d) => Number(d.cry_count || 0)), 0),
      commentCount: Math.max(...drafts.map((d) => Number(d.comment_count || 0)), 0),
      viewsAll: null,
      civitaiNsfwLevel: extra.nsfwLevel,
      characterNames: extra.characterNames,
      characterAliases: extra.characterAliases,
      modelNames: extra.modelNames,
      modelIds: extra.modelIds,
      topVisualTags: extra.topVisualTags,
      imageHashes: extra.hashes,
      commentsJson: primary.comments_json ? String(primary.comments_json) : null,
    });
  }

  return catalog;
}

/**
 * Tool: `search_posts` — searches all locally tracked published Civitai posts with filters.
 */
export function searchPostsForLlm(
  args: Record<string, unknown>,
  ctx: InsightsToolContext
): Record<string, unknown> {
  const timeZone = resolveSafeTimeZone(ctx.timeZone);
  const catalog = loadInsightsPostCatalog(timeZone);

  const character = typeof args.character === 'string' ? args.character.trim().toLowerCase() : '';
  const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
  const dateFrom = typeof args.dateFrom === 'string' ? args.dateFrom.trim().slice(0, 10) : '';
  const dateTo = typeof args.dateTo === 'string' ? args.dateTo.trim().slice(0, 10) : '';
  const domain = typeof args.domain === 'string' ? args.domain.trim().toLowerCase() : '';
  const minImages = args.minImages !== undefined ? Number(args.minImages) : null;
  const maxReactions = args.maxReactions !== undefined ? Number(args.maxReactions) : null;
  const sortBy = typeof args.sortBy === 'string' ? args.sortBy.trim().toLowerCase() : 'newest';
  const limit = Math.min(15, Math.max(1, Number(args.limit) || 8));

  const filtered = catalog.filter((p) => {
    if (character) {
      const hay = [
        ...p.characterNames,
        ...p.characterAliases,
        ...p.modelNames,
        p.title || '',
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(character)) return false;
    }
    if (query) {
      const hay = [
        p.title || '',
        ...p.characterNames,
        ...p.characterAliases,
        ...p.modelNames,
        ...p.topVisualTags,
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(query)) return false;
    }
    if (dateFrom && (!p.localDate || p.localDate < dateFrom)) return false;
    if (dateTo && (!p.localDate || p.localDate > dateTo)) return false;
    if (domain && p.domain.toLowerCase() !== domain) return false;
    if (minImages !== null && Number.isFinite(minImages) && p.imageCount < minImages) return false;
    if (maxReactions !== null && Number.isFinite(maxReactions) && p.reactionCount > maxReactions) {
      return false;
    }
    return true;
  });

  if (sortBy === 'reactions') {
    filtered.sort((a, b) => b.reactionCount - a.reactionCount || b.postCreatedMs - a.postCreatedMs);
  } else if (sortBy === 'reactions_per_image') {
    filtered.sort(
      (a, b) => b.reactionsPerImage - a.reactionsPerImage || b.reactionCount - a.reactionCount
    );
  } else {
    filtered.sort((a, b) => b.postCreatedMs - a.postCreatedMs || b.postId - a.postId);
  }

  const posts = filtered.slice(0, limit).map((p) => ({
    postId: p.postId,
    title: p.title,
    domain: p.domain,
    imageCount: p.imageCount,
    isModelShowcase: p.isModelShowcase,
    localDate: p.localDate,
    postCreatedAt: p.postCreatedAt,
    statsSyncedAt: p.statsSyncedAt,
    source: p.source,
    characterNames: p.characterNames,
    modelNames: p.modelNames,
    reactionCount: p.reactionCount,
    reactionsPerImage: p.reactionsPerImage,
    commentCount: p.commentCount,
    viewsAll: p.viewsAll,
    tags: p.topVisualTags.slice(0, 6),
  }));

  return {
    timeZone,
    totalInDatabase: catalog.length,
    totalMatching: filtered.length,
    returnedCount: posts.length,
    posts,
  };
}

/**
 * Tool: `get_post_details` — fetches reaction breakdown, visual tags, prompt snippets,
 * comments, and historical metric snapshots for a specific Civitai post ID.
 */
export function getPostDetailsForLlm(
  args: Record<string, unknown>,
  ctx: InsightsToolContext
): Record<string, unknown> {
  const postId = Number(args.postId);
  if (!Number.isInteger(postId) || postId <= 0) {
    return { error: 'postId must be a positive integer.' };
  }

  const timeZone = resolveSafeTimeZone(ctx.timeZone);
  const catalog = loadInsightsPostCatalog(timeZone);
  const post = catalog.find((p) => p.postId === postId);
  if (!post) {
    return { error: `Post #${postId} was not found in the local Civitai database.` };
  }

  // Extract up to 3 prompt snippets from local image_metadata for the post's images
  const promptSnippets: string[] = [];
  if (post.imageHashes.length > 0) {
    const placeholders = post.imageHashes.map(() => '?').join(', ');
    const metaRows = db
      .prepare(
        `SELECT DISTINCT im.positive_prompt
         FROM images i
         JOIN image_metadata im ON im.image_id = i.id
         WHERE i.content_hash IN (${placeholders})
           AND im.positive_prompt IS NOT NULL
           AND TRIM(im.positive_prompt) != ''
         LIMIT 3`
      )
      .all(...post.imageHashes) as Array<{ positive_prompt: string }>;
    for (const mr of metaRows) {
      const cleaned = mr.positive_prompt.replace(/\s+/g, ' ').trim();
      if (cleaned) {
        promptSnippets.push(cleaned.length > 200 ? `${cleaned.slice(0, 197)}...` : cleaned);
      }
    }
  }

  const comments = parseJsonArray<any>(post.commentsJson)
    .map((c) => ({
      author: String(c?.username || c?.author || 'User'),
      createdAt: c?.createdAt ?? null,
      text: stripHtml(String(c?.content || c?.text || '')).slice(0, 180),
    }))
    .filter((c) => Boolean(c.text))
    .slice(0, 10);

  const snapshots = db
    .prepare(
      `SELECT captured_at, image_count, reaction_count, heart_count, like_count,
              laugh_count, cry_count, comment_count
       FROM civitai_post_metric_snapshots
       WHERE civitai_post_id = ?
       ORDER BY captured_at DESC, id DESC
       LIMIT 10`
    )
    .all(postId) as Array<Record<string, any>>;

  return {
    postId: post.postId,
    title: post.title,
    domain: post.domain,
    imageCount: post.imageCount,
    isModelShowcase: post.isModelShowcase,
    localDate: post.localDate,
    postCreatedAt: post.postCreatedAt,
    statsSyncedAt: post.statsSyncedAt,
    source: post.source,
    civitaiNsfwLevel: post.civitaiNsfwLevel,
    characterNames: post.characterNames,
    modelNames: post.modelNames,
    reactions: {
      total: post.reactionCount,
      perImage: post.reactionsPerImage,
      heart: post.heartCount,
      like: post.likeCount,
      laugh: post.laughCount,
      cry: post.cryCount,
    },
    commentCount: post.commentCount,
    viewsAll: post.viewsAll,
    visualTags: post.topVisualTags,
    promptSnippets,
    comments,
    metricSnapshots: snapshots.reverse().map((s) => ({
      capturedAt: s.captured_at,
      localDate: formatLocalDateYmd(s.captured_at, timeZone),
      reactionCount: Number(s.reaction_count || 0),
      commentCount: Number(s.comment_count || 0),
    })),
  };
}
