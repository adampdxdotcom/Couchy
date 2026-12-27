import type Database from 'better-sqlite3';
import { db } from '../../../db.ts';
import type { CivitaiScheduledImagePostItem } from '../../../../shared/civitaiUploadTypes.ts';

interface ScheduledImageRow {
  civitai_post_id: number;
  image_id: number;
  title: string | null;
  scheduled_at: string | null;
  draft_url: string | null;
  filename: string | null;
  character_name: string | null;
}

/**
 * Lists Civitai image posts scheduled from Couchy (`image_civitai_drafts.status = 'scheduled'`),
 * grouped by `civitai_post_id` with a cover thumbnail URL and image count for release calendars.
 */
export function listLocalScheduledCivitaiImagePosts(
  targetDb: Database.Database = db
): CivitaiScheduledImagePostItem[] {
  const rows = targetDb
    .prepare(
      `SELECT d.civitai_post_id,
              d.image_id,
              d.title,
              d.scheduled_at,
              d.draft_url,
              i.filename,
              (
                SELECT c.name
                FROM image_characters ic
                JOIN characters c ON c.id = ic.character_id
                WHERE ic.image_content_hash = i.content_hash
                  AND ic.status IN ('confirmed', 'suggested')
                ORDER BY CASE WHEN ic.status = 'confirmed' THEN 0 ELSE 1 END, ic.id ASC
                LIMIT 1
              ) AS character_name
       FROM image_civitai_drafts d
       JOIN images i ON i.id = d.image_id
       WHERE LOWER(d.status) = 'scheduled'
         AND d.scheduled_at IS NOT NULL
         AND TRIM(d.scheduled_at) != ''
         AND COALESCE(i.is_missing, 0) = 0
       ORDER BY d.scheduled_at ASC, d.id ASC`
    )
    .all() as ScheduledImageRow[];

  const grouped = new Map<
    number,
    {
      civitaiPostId: number;
      title: string;
      scheduledAt: string;
      imageId: number;
      imageIds: Set<number>;
      characterName: string | null;
      filename: string;
      draftUrl: string | null;
    }
  >();

  for (const row of rows) {
    const postId = Number(row.civitai_post_id);
    const imageId = Number(row.image_id);
    if (!Number.isInteger(postId) || postId <= 0 || !Number.isInteger(imageId) || imageId <= 0) {
      continue;
    }
    const parsedDate = row.scheduled_at ? new Date(String(row.scheduled_at)) : null;
    if (!parsedDate || Number.isNaN(parsedDate.getTime())) continue;
    const iso = parsedDate.toISOString();

    const existing = grouped.get(postId);
    const cleanTitle = (row.title || '').trim();
    const cleanChar = (row.character_name || '').trim() || null;
    const cleanFilename = (row.filename || '').trim();
    const cleanDraftUrl = (row.draft_url || '').trim() || null;

    if (!existing) {
      grouped.set(postId, {
        civitaiPostId: postId,
        title: cleanTitle,
        scheduledAt: iso,
        imageId,
        imageIds: new Set([imageId]),
        characterName: cleanChar,
        filename: cleanFilename,
        draftUrl: cleanDraftUrl,
      });
    } else {
      existing.imageIds.add(imageId);
      if (!existing.title && cleanTitle) existing.title = cleanTitle;
      if (!existing.characterName && cleanChar) existing.characterName = cleanChar;
      if (!existing.draftUrl && cleanDraftUrl) existing.draftUrl = cleanDraftUrl;
    }
  }

  return Array.from(grouped.values())
    .map((entry) => ({
      civitaiPostId: entry.civitaiPostId,
      title: entry.title,
      scheduledAt: entry.scheduledAt,
      imageId: entry.imageId,
      imageCount: entry.imageIds.size,
      thumbnailUrl: `/api/images/${entry.imageId}/thumbnail`,
      characterName: entry.characterName,
      filename: entry.filename,
      draftUrl: entry.draftUrl,
    }))
    .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt));
}
