import { db } from '../../../db.ts';
import { parseUtcMs } from '../core/civitaiParseUtils.ts';
import type { CivitaiModelPostMarker } from '../../../../shared/civitaiPerformanceTypes.ts';

interface DraftPostRow {
  civitai_post_id: number;
  model_version_id: number | null;
  image_id: number | null;
  image_content_hash: string | null;
  title: string | null;
  draft_url: string | null;
  published_url: string | null;
  reaction_count: number;
  comment_count: number;
  post_images_json: string | null;
  scheduled_at: string | null;
  created_at: string | null;
}

interface AccountPostRow {
  civitai_post_id: number;
  domain: string | null;
  published_url: string | null;
  thumbnail_url: string | null;
  image_count: number;
  reaction_count: number;
  comment_count: number;
  post_created_at: string | null;
  model_version_ids_json: string | null;
}

interface MutablePostMarker {
  postId: number;
  postedAtMs: number;
  postedAt: string;
  hasAuthoritativeTime: boolean;
  title: string | null;
  imageCount: number;
  reactionCount: number;
  commentCount: number;
  thumbnailUrl: string | null;
  civitaiUrl: string;
}

function countJsonArray(raw: string | null): number {
  if (!raw) return 0;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
}

function parseVersionIdsJson(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.map((v) => String(v)).filter(Boolean) : [];
  } catch {
    return [];
  }
}

/**
 * Resolves all published Civitai photo posts associated with a given `civitaiModelId`
 * (via its model version IDs or linked character's confirmed images) within `[windowStartMs, nowMs]`.
 * Mirrors the post-matching rules in `getCivitaiUploadedModelsPerformance`.
 */
export function getCivitaiModelPostMarkers(params: {
  civitaiModelId: string;
  windowStartMs: number;
  nowMs: number;
}): CivitaiModelPostMarker[] {
  const modelId = String(params.civitaiModelId || '').trim();
  if (!modelId) return [];

  // 1. Gather all known version IDs and local model IDs for this Civitai model
  const versionIdSet = new Set<string>();
  const localModelIds = new Set<number>();

  const localModels = db
    .prepare(`SELECT id, civitai_version_id FROM models WHERE civitai_id = ?`)
    .all(modelId) as Array<{ id: number; civitai_version_id: string | null }>;
  for (const m of localModels) {
    localModelIds.add(Number(m.id));
    if (m.civitai_version_id && String(m.civitai_version_id).trim()) {
      versionIdSet.add(String(m.civitai_version_id).trim());
    }
  }

  const snapVersions = db
    .prepare(
      `SELECT DISTINCT civitai_version_id
       FROM civitai_model_version_metric_snapshots
       WHERE civitai_model_id = ?`
    )
    .all(modelId) as Array<{ civitai_version_id: string }>;
  for (const v of snapVersions) {
    if (v.civitai_version_id && String(v.civitai_version_id).trim()) {
      versionIdSet.add(String(v.civitai_version_id).trim());
    }
  }

  // Also pick up any local model rows linked only by version ID
  if (versionIdSet.size > 0) {
    const placeholders = Array.from(versionIdSet)
      .map(() => '?')
      .join(', ');
    const extraLocal = db
      .prepare(`SELECT id FROM models WHERE civitai_version_id IN (${placeholders})`)
      .all(...Array.from(versionIdSet)) as Array<{ id: number }>;
    for (const row of extraLocal) {
      localModelIds.add(Number(row.id));
    }
  }

  // 2. Find linked character's confirmed image IDs & hashes (if this model is linked to a character)
  const charImageIds = new Set<number>();
  const charImageHashes = new Set<string>();
  if (localModelIds.size > 0) {
    const mPlaceholders = Array.from(localModelIds)
      .map(() => '?')
      .join(', ');
    const charRows = db
      .prepare(`SELECT DISTINCT character_id FROM character_loras WHERE model_id IN (${mPlaceholders})`)
      .all(...Array.from(localModelIds)) as Array<{ character_id: number }>;

    if (charRows.length > 0) {
      const cPlaceholders = charRows.map(() => '?').join(', ');
      const imgs = db
        .prepare(
          `SELECT ic.image_id, COALESCE(ic.image_content_hash, i.content_hash) AS content_hash
           FROM image_characters ic
           LEFT JOIN images i ON i.id = ic.image_id
           WHERE ic.status = 'confirmed' AND ic.character_id IN (${cPlaceholders})`
        )
        .all(...charRows.map((c) => Number(c.character_id))) as Array<{
        image_id: number | null;
        content_hash: string | null;
      }>;
      for (const img of imgs) {
        if (img.image_id !== null) charImageIds.add(Number(img.image_id));
        if (img.content_hash) charImageHashes.add(String(img.content_hash));
      }
    }
  }

  if (versionIdSet.size === 0 && charImageIds.size === 0 && charImageHashes.size === 0) {
    return [];
  }

  const byPostId = new Map<number, MutablePostMarker>();

  // 3. Scan account-wide synced posts first (authoritative Civitai `post_created_at`)
  const accountPosts = db
    .prepare(
      `SELECT
         civitai_post_id, domain, published_url, thumbnail_url,
         COALESCE(image_count, 1) AS image_count,
         COALESCE(reaction_count, 0) AS reaction_count,
         COALESCE(comment_count, 0) AS comment_count,
         post_created_at, model_version_ids_json
       FROM civitai_account_posts`
    )
    .all() as AccountPostRow[];

  const accountPostById = new Map<number, AccountPostRow>();
  for (const row of accountPosts) {
    const postId = Number(row.civitai_post_id);
    if (!postId) continue;
    accountPostById.set(postId, row);

    const vids = parseVersionIdsJson(row.model_version_ids_json);
    if (!vids.some((vid) => versionIdSet.has(vid))) continue;

    const postedAtMs = parseUtcMs(row.post_created_at);
    if (!postedAtMs) continue;

    const domain = row.domain === 'civitai.red' ? 'civitai.red' : 'civitai.com';
    byPostId.set(postId, {
      postId,
      postedAtMs,
      postedAt: new Date(postedAtMs).toISOString(),
      hasAuthoritativeTime: true,
      title: null,
      imageCount: Math.max(1, Number(row.image_count || 1)),
      reactionCount: Math.max(0, Number(row.reaction_count || 0)),
      commentCount: Math.max(0, Number(row.comment_count || 0)),
      thumbnailUrl: row.thumbnail_url || null,
      civitaiUrl: row.published_url || `https://${domain}/posts/${postId}`,
    });
  }

  // 4. Scan locally published drafts (adds titles, local thumbnails, and character-matched posts)
  const drafts = db
    .prepare(
      `SELECT
         civitai_post_id, model_version_id, image_id, image_content_hash,
         title, draft_url, published_url,
         COALESCE(reaction_count, 0) AS reaction_count,
         COALESCE(comment_count, 0) AS comment_count,
         post_images_json, scheduled_at, created_at
       FROM image_civitai_drafts
       WHERE status = 'published'
       ORDER BY id DESC`
    )
    .all() as DraftPostRow[];

  const draftRowCountByPost = new Map<number, number>();
  for (const d of drafts) {
    const pid = Number(d.civitai_post_id);
    if (pid) draftRowCountByPost.set(pid, (draftRowCountByPost.get(pid) || 0) + 1);
  }

  for (const d of drafts) {
    const postId = Number(d.civitai_post_id);
    if (!postId) continue;

    const matchesVersion =
      d.model_version_id !== null && versionIdSet.has(String(d.model_version_id));
    const matchesChar =
      (d.image_id !== null && charImageIds.has(Number(d.image_id))) ||
      (Boolean(d.image_content_hash) && charImageHashes.has(String(d.image_content_hash)));

    const existing = byPostId.get(postId);
    if (!existing && !matchesVersion && !matchesChar) continue;

    const acct = accountPostById.get(postId);
    const localThumb = d.image_id ? `/api/images/${Number(d.image_id)}/thumbnail` : null;
    const cleanTitle = d.title && d.title.trim() ? d.title.trim() : null;
    const inferredCount = Math.max(
      1,
      countJsonArray(d.post_images_json),
      draftRowCountByPost.get(postId) || 1
    );

    if (existing) {
      if (!existing.title && cleanTitle) existing.title = cleanTitle;
      if (localThumb) existing.thumbnailUrl = localThumb;
      existing.imageCount = Math.max(existing.imageCount, inferredCount);
      existing.reactionCount = Math.max(existing.reactionCount, Number(d.reaction_count || 0));
      existing.commentCount = Math.max(existing.commentCount, Number(d.comment_count || 0));
      continue;
    }

    // Resolve publish time: authoritative account post -> scheduled_at (if already passed) -> created_at
    const acctMs = parseUtcMs(acct?.post_created_at);
    const schedMs = parseUtcMs(d.scheduled_at);
    const createdMs = parseUtcMs(d.created_at);
    const postedAtMs =
      acctMs > 0
        ? acctMs
        : schedMs > 0 && schedMs <= params.nowMs
          ? schedMs
          : createdMs;
    if (!postedAtMs) continue;

    byPostId.set(postId, {
      postId,
      postedAtMs,
      postedAt: new Date(postedAtMs).toISOString(),
      hasAuthoritativeTime: acctMs > 0,
      title: cleanTitle,
      imageCount: Math.max(inferredCount, Number(acct?.image_count || 1)),
      reactionCount: Math.max(Number(d.reaction_count || 0), Number(acct?.reaction_count || 0)),
      commentCount: Math.max(Number(d.comment_count || 0), Number(acct?.comment_count || 0)),
      thumbnailUrl: localThumb || acct?.thumbnail_url || null,
      civitaiUrl:
        acct?.published_url ||
        d.published_url ||
        d.draft_url ||
        `https://civitai.com/posts/${postId}`,
    });
  }

  return Array.from(byPostId.values())
    .filter((m) => m.postedAtMs >= params.windowStartMs && m.postedAtMs <= params.nowMs)
    .sort((a, b) => a.postedAtMs - b.postedAtMs)
    .map((m) => ({
      postId: m.postId,
      postedAt: m.postedAt,
      title: m.title,
      imageCount: m.imageCount,
      reactionCount: m.reactionCount,
      commentCount: m.commentCount,
      thumbnailUrl: m.thumbnailUrl,
      civitaiUrl: m.civitaiUrl,
    }));
}
