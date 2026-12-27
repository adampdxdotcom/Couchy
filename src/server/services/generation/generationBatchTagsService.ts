import { db } from '../../db.ts';
import { notifyWorkspaceDataChanged } from '../comfyuiLiveMonitor.ts';
import { normalizeBatchTags } from '../../../shared/quickGenTagUtils.ts';

const DEFAULT_NEW_TAG_COLOR = '#6366f1';

/** Parses serialized `generation_batches.tags_json` safely into normalized tag names. */
export function parseBatchTagsJson(raw: string | null | undefined): string[] {
  if (!raw || typeof raw !== 'string') return [];
  try {
    return normalizeBatchTags(JSON.parse(raw));
  } catch {
    return [];
  }
}

/** Looks up the normalized Quick Gen tags associated with a generation item's parent batch. */
export function getBatchTagsByItemId(itemId: number): string[] {
  if (!db.open || !itemId || itemId <= 0) return [];
  const row = db
    .prepare(
      `SELECT gb.tags_json
       FROM generation_items gi
       JOIN generation_batches gb ON gb.id = gi.batch_id
       WHERE gi.id = ?`
    )
    .get(itemId) as { tags_json?: string | null } | undefined;
  return parseBatchTagsJson(row?.tags_json);
}

/**
 * Ensures each requested tag exists in `tags` (reusing existing case-insensitive matches or
 * creating new lowercase tags) and links them to every given image via `image_tags`.
 */
export function applyTagsToImageIds(
  imageIds: number[],
  tagNames: string[]
): { appliedCount: number; createdTags: string[] } {
  if (!db.open) return { appliedCount: 0, createdTags: [] };
  const normalizedTags = normalizeBatchTags(tagNames);
  const uniqueImageIds = Array.from(
    new Set(imageIds.filter((id) => Number.isInteger(id) && id > 0))
  );
  if (normalizedTags.length === 0 || uniqueImageIds.length === 0) {
    return { appliedCount: 0, createdTags: [] };
  }

  const findTagStmt = db.prepare('SELECT id, name FROM tags WHERE name = ? COLLATE NOCASE LIMIT 1');
  const insertTagStmt = db.prepare('INSERT OR IGNORE INTO tags (name, color) VALUES (?, ?)');
  const findImageStmt = db.prepare('SELECT id, content_hash FROM images WHERE id = ? LIMIT 1');
  const insertImageTagStmt = db.prepare(
    'INSERT OR IGNORE INTO image_tags (image_content_hash, image_id, tag_id) VALUES (?, ?, ?)'
  );

  const createdTags: string[] = [];
  let appliedCount = 0;

  const tx = db.transaction(() => {
    const resolvedTagIds: number[] = [];
    for (const rawName of normalizedTags) {
      const existing = findTagStmt.get(rawName) as { id: number; name: string } | undefined;
      if (existing) {
        resolvedTagIds.push(existing.id);
        continue;
      }

      // Normalize newly created tags to lowercase so variants never drift
      const canonicalNewName = rawName.toLowerCase();
      const info = insertTagStmt.run(canonicalNewName, DEFAULT_NEW_TAG_COLOR);
      if (info.changes > 0) {
        resolvedTagIds.push(Number(info.lastInsertRowid));
        createdTags.push(canonicalNewName);
      } else {
        const refetched = findTagStmt.get(canonicalNewName) as { id: number } | undefined;
        if (refetched) resolvedTagIds.push(refetched.id);
      }
    }

    if (resolvedTagIds.length === 0) return;

    for (const imageId of uniqueImageIds) {
      const img = findImageStmt.get(imageId) as { id: number; content_hash: string } | undefined;
      if (!img?.content_hash) continue;
      for (const tagId of resolvedTagIds) {
        const res = insertImageTagStmt.run(img.content_hash, img.id, tagId);
        if (res.changes > 0) appliedCount += 1;
      }
    }
  });

  tx();

  if (createdTags.length > 0 || appliedCount > 0) {
    notifyWorkspaceDataChanged();
  }

  return { appliedCount, createdTags };
}

/**
 * Applies any Quick Gen batch tags stored for `itemId` onto every image produced by that item.
 */
export function applyGenerationBatchTagsForItem(
  itemId: number,
  imageIds: number[]
): { appliedCount: number; createdTags: string[] } {
  const batchTags = getBatchTagsByItemId(itemId);
  if (batchTags.length === 0) return { appliedCount: 0, createdTags: [] };
  return applyTagsToImageIds(imageIds, batchTags);
}
