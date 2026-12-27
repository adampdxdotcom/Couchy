import { db } from '../../../db.ts';
import { notifyWorkspaceDataChanged } from '../../comfyuiLiveMonitor.ts';
import {
  listUnseenAccountCivitaiPosts,
  markAccountCivitaiPostSeen,
  markAllAccountCivitaiPostsSeen,
} from './civitaiAccountPostsService.ts';
import { summarizeCivitaiDraftRows } from './civitaiDraftStatsMapper.ts';
import type { CivitaiUnseenActivityItem } from '../../../../shared/apiTypes.ts';

/**
 * Returns a compact list of unseen Civitai activity across both locally shared images
 * (`image_civitai_drafts`) and account-wide Civitai posts (`civitai_account_posts`).
 */
export function listUnseenCivitaiActivity(): CivitaiUnseenActivityItem[] {
  const rows = db
    .prepare(
      `
      SELECT
        i.id AS resolved_image_id,
        d.*
      FROM image_civitai_drafts d
      JOIN images i
        ON (d.image_id = i.id OR (d.image_content_hash != '' AND d.image_content_hash = i.content_hash))
      LEFT JOIN ratings r ON r.content_hash = i.content_hash
      WHERE i.is_missing = 0
        AND COALESCE(i.is_uploaded_reference, 0) = 0
        AND COALESCE(r.is_rejected, 0) = 0
        AND COALESCE(r.is_archived, 0) = 0
        AND d.status = 'published'
        AND (
          COALESCE(d.reaction_count, 0) > COALESCE(d.seen_reaction_count, 0)
          OR COALESCE(d.comment_count, 0) > COALESCE(d.seen_comment_count, 0)
        )
      ORDER BY d.id DESC
    `
    )
    .all() as any[];

  const rowsByImageId = new Map<number, any[]>();
  for (const row of rows) {
    const imgId = Number(row.resolved_image_id);
    const list = rowsByImageId.get(imgId);
    if (list) list.push(row);
    else rowsByImageId.set(imgId, [row]);
  }

  const out: CivitaiUnseenActivityItem[] = [];

  for (const [imageId, imgRows] of rowsByImageId.entries()) {
    const summary = summarizeCivitaiDraftRows(imgRows);
    if (summary && summary.hasUnseenActivity) {
      // Deduplicate by civitai_post_id (rows are ordered d.id DESC) to sum only unseen deltas
      const seenPostIds = new Set<number>();
      let newReactionCount = 0;
      let newCommentCount = 0;
      for (const row of imgRows) {
        const pid = Number(row.civitai_post_id || 0);
        if (pid > 0 && seenPostIds.has(pid)) continue;
        if (pid > 0) seenPostIds.add(pid);
        newReactionCount += Math.max(
          0,
          Number(row.reaction_count || 0) - Number(row.seen_reaction_count || 0)
        );
        newCommentCount += Math.max(
          0,
          Number(row.comment_count || 0) - Number(row.seen_comment_count || 0)
        );
      }

      const primary = imgRows[0];
      out.push({
        imageId,
        civitaiPostId: primary?.civitai_post_id ? Number(primary.civitai_post_id) : undefined,
        publishedUrl: summary.primaryUrl || null,
        source: 'local_share',
        reactionCount: summary.reactionCount,
        commentCount: summary.commentCount,
        newReactionCount,
        newCommentCount,
        hasUnseenActivity: true,
      });
    }
  }

  // Exclude posts already owned by published local Image Inspector drafts to avoid double alerts
  const publishedDraftPostIds = new Set<number>(
    (
      db
        .prepare(`SELECT DISTINCT civitai_post_id FROM image_civitai_drafts WHERE status = 'published'`)
        .all() as Array<{ civitai_post_id: number }>
    ).map((r) => Number(r.civitai_post_id))
  );

  const accountUnseen = listUnseenAccountCivitaiPosts(publishedDraftPostIds);
  for (const post of accountUnseen) {
    out.push({
      imageId: null,
      civitaiPostId: post.civitaiPostId,
      publishedUrl: post.publishedUrl,
      thumbnailUrl: post.thumbnailUrl,
      source: 'account_post',
      reactionCount: post.reactionCount,
      commentCount: post.commentCount,
      newReactionCount: post.newReactionCount,
      newCommentCount: post.newCommentCount,
      hasUnseenActivity: true,
    });
  }

  return out;
}

/**
 * Marks all current Civitai reaction and comment counts on an image's shared posts as seen,
 * including sibling rows belonging to the same multi-image Civitai post.
 */
export function markCivitaiActivitySeenForImage(imageId: number): boolean {
  const imageRow = db
    .prepare('SELECT id, content_hash FROM images WHERE id = ?')
    .get(imageId) as { id: number; content_hash: string } | undefined;
  if (!imageRow) return false;

  const info = db
    .prepare(
      `UPDATE image_civitai_drafts
       SET seen_reaction_count = MAX(seen_reaction_count, reaction_count),
           seen_comment_count = MAX(seen_comment_count, comment_count)
       WHERE status = 'published'
         AND (reaction_count > seen_reaction_count OR comment_count > seen_comment_count)
         AND (
           image_id = ?
           OR (image_content_hash != '' AND image_content_hash = ?)
           OR civitai_post_id IN (
             SELECT civitai_post_id
             FROM image_civitai_drafts
             WHERE (image_id = ? OR (image_content_hash != '' AND image_content_hash = ?))
               AND status = 'published'
           )
         )`
    )
    .run(imageId, imageRow.content_hash, imageId, imageRow.content_hash);

  if (info.changes > 0) {
    // Also sync seen state on matching account-wide post records if present
    db.prepare(
      `UPDATE civitai_account_posts
       SET seen_reaction_count = MAX(seen_reaction_count, reaction_count),
           seen_comment_count = MAX(seen_comment_count, comment_count)
       WHERE civitai_post_id IN (
         SELECT civitai_post_id
         FROM image_civitai_drafts
         WHERE (image_id = ? OR (image_content_hash != '' AND image_content_hash = ?))
           AND status = 'published'
       )`
    ).run(imageId, imageRow.content_hash);
    notifyWorkspaceDataChanged();
  }
  return info.changes > 0;
}

/**
 * Marks a single account-wide Civitai post as seen and notifies connected UI clients.
 */
export function markCivitaiAccountPostSeen(postId: number): boolean {
  const changed = markAccountCivitaiPostSeen(postId);
  if (changed) {
    notifyWorkspaceDataChanged();
  }
  return changed;
}

/**
 * Marks all current Civitai reaction and comment counts across both local shared posts
 * and account-wide Civitai posts as seen.
 */
export function markAllCivitaiActivitySeen(): number {
  const info = db
    .prepare(
      `UPDATE image_civitai_drafts
       SET seen_reaction_count = MAX(seen_reaction_count, reaction_count),
           seen_comment_count = MAX(seen_comment_count, comment_count)
       WHERE status = 'published'
         AND (reaction_count > seen_reaction_count OR comment_count > seen_comment_count)`
    )
    .run();

  const accountUpdated = markAllAccountCivitaiPostsSeen();
  const totalChanges = info.changes + accountUpdated;

  if (totalChanges > 0) {
    notifyWorkspaceDataChanged();
  }
  return totalChanges;
}
