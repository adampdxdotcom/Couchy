import { db } from '../../db.ts';
import {
  buildSeedSnapshotFromImage,
  findPrimaryIterativeSeriesForImage,
} from './seriesHelpers.ts';

/**
 * Attaches a newly generated image to an existing or new series.
 * - If continuing from the latest image of `seriesId`, appends to `seriesId`.
 * - If branching from an image in the middle of `seriesId`, creates a new series
 *   copying the lineage up to `branchFromImageId` (with its edit history) plus the new image.
 * - If starting from a standalone image (`branchFromImageId` without `seriesId`),
 *   creates a new series with `[branchFromImageId, imageId]`.
 * - If starting a fresh conversation (`chatSnapshotJson` present), creates a 1-item series.
 */
export function attachGeneratedImageToSeries(params: {
  imageId: number;
  seriesId?: number | null;
  branchFromImageId?: number | null;
  chatSnapshotJson?: string | null;
  preferredStepOrder?: number | null;
}): number | null {
  const { imageId, seriesId, branchFromImageId, chatSnapshotJson, preferredStepOrder } = params;
  if (!imageId || imageId <= 0) return null;

  const tx = db.transaction((): number | null => {
    // 1. Resolve seriesId if branchFromImageId was provided without an explicit seriesId
    let targetSeriesId = seriesId && seriesId > 0 ? Number(seriesId) : null;
    const sourceId =
      branchFromImageId && branchFromImageId > 0 && branchFromImageId !== imageId
        ? Number(branchFromImageId)
        : null;

    if (!targetSeriesId && sourceId) {
      // Check if sourceId already belongs to an iterative series (never auto-append onto a multi_shot set)
      const primary = findPrimaryIterativeSeriesForImage(sourceId);
      if (primary) {
        targetSeriesId = primary.series_id;
      }
    }

    // Never append or copy parallel sibling shots when branching/upscaling from a multi_shot set
    if (targetSeriesId) {
      const seriesRow = db
        .prepare(`SELECT id, series_kind FROM image_series WHERE id = ?`)
        .get(targetSeriesId) as { id: number; series_kind?: string | null } | undefined;

      if (seriesRow?.series_kind === 'multi_shot' && sourceId) {
        targetSeriesId = null;
      }
    }

    // Case 1: Target series exists
    if (targetSeriesId) {
      const seriesRow = db
        .prepare(`SELECT id FROM image_series WHERE id = ?`)
        .get(targetSeriesId) as { id: number } | undefined;

      const existingItems = db
        .prepare(
          `SELECT series_id, image_id, step_order, chat_snapshot_json
           FROM image_series_items
           WHERE series_id = ?
           ORDER BY step_order ASC`
        )
        .all(targetSeriesId) as {
        series_id: number;
        image_id: number;
        step_order: number;
        chat_snapshot_json: string | null;
      }[];

      // Pre-created empty batch series (first arriving shot)
      if (seriesRow && existingItems.length === 0 && !sourceId) {
        const initialStep =
          preferredStepOrder !== undefined && preferredStepOrder !== null && preferredStepOrder >= 0
            ? preferredStepOrder
            : 0;
        db.prepare(
          `INSERT OR REPLACE INTO image_series_items (series_id, image_id, step_order, chat_snapshot_json)
           VALUES (?, ?, ?, ?)`
        ).run(targetSeriesId, imageId, initialStep, chatSnapshotJson ?? null);
        db.prepare(`UPDATE image_series SET updated_at = datetime('now') WHERE id = ?`).run(
          targetSeriesId
        );
        return targetSeriesId;
      }

      if (existingItems.length > 0) {
        // Idempotency guard: if this generated image is already attached to this series, leave it intact
        if (existingItems.some((it) => it.image_id === imageId)) {
          return targetSeriesId;
        }

        const branchIdx = sourceId
          ? existingItems.findIndex((it) => it.image_id === sourceId)
          : existingItems.length - 1;

        // Branching from the middle of a stack: split off a new series with history up to branchIdx
        if (branchIdx >= 0 && branchIdx < existingItems.length - 1) {
          // Idempotency guard: avoid creating a duplicate split series if already split by another worker
          const existingSplit = db
            .prepare(
              `SELECT a.series_id
               FROM image_series_items a
               JOIN image_series_items b ON b.series_id = a.series_id
               WHERE a.image_id = ? AND b.image_id = ? AND b.step_order = a.step_order + 1
               LIMIT 1`
            )
            .get(sourceId, imageId) as { series_id: number } | undefined;
          if (existingSplit) {
            return existingSplit.series_id;
          }

          const newSeriesInfo = db
            .prepare(`INSERT INTO image_series (poster_image_id, series_kind) VALUES (NULL, 'iterative')`)
            .run();
          const newSeriesId = Number(newSeriesInfo.lastInsertRowid);

          const insertItem = db.prepare(
            `INSERT INTO image_series_items (series_id, image_id, step_order, chat_snapshot_json)
             VALUES (?, ?, ?, ?)`
          );
          for (let i = 0; i <= branchIdx; i++) {
            const ancestor = existingItems[i];
            insertItem.run(
              newSeriesId,
              ancestor.image_id,
              i,
              ancestor.chat_snapshot_json ?? null
            );
          }
          insertItem.run(newSeriesId, imageId, branchIdx + 1, chatSnapshotJson ?? null);
          return newSeriesId;
        }

        // Continuing or completing a multi-image batch item: preserve deterministic item_index slot if free
        const maxStep = existingItems[existingItems.length - 1].step_order;
        const canUsePreferredStep =
          !sourceId &&
          preferredStepOrder !== undefined &&
          preferredStepOrder !== null &&
          preferredStepOrder >= 0 &&
          !existingItems.some((it) => it.step_order === preferredStepOrder);
        const targetStep = canUsePreferredStep ? preferredStepOrder : maxStep + 1;

        db.prepare(
          `INSERT OR REPLACE INTO image_series_items (series_id, image_id, step_order, chat_snapshot_json)
           VALUES (?, ?, ?, ?)`
        ).run(targetSeriesId, imageId, targetStep, chatSnapshotJson ?? null);

        db.prepare(`UPDATE image_series SET updated_at = datetime('now') WHERE id = ?`).run(
          targetSeriesId
        );
        return targetSeriesId;
      }
    }

    // Case 2: Starting a series from a standalone image (via Conversation or Upscale)
    if (sourceId) {
      // Idempotency guard: reuse existing [sourceId, imageId] series if already created
      const existingPair = db
        .prepare(
          `SELECT a.series_id
           FROM image_series_items a
           JOIN image_series_items b ON b.series_id = a.series_id
           WHERE a.image_id = ? AND b.image_id = ? AND b.step_order = a.step_order + 1
           LIMIT 1`
        )
        .get(sourceId, imageId) as { series_id: number } | undefined;
      if (existingPair) {
        return existingPair.series_id;
      }

      const favRow = db
        .prepare(
          `SELECT r.is_favorite
           FROM images i
           LEFT JOIN ratings r ON r.content_hash = i.content_hash
           WHERE i.id = ?`
        )
        .get(sourceId) as { is_favorite?: number } | undefined;
      const initialPosterId = favRow?.is_favorite ? sourceId : null;

      const newSeriesInfo = db
        .prepare(`INSERT INTO image_series (poster_image_id, series_kind) VALUES (?, 'iterative')`)
        .run(initialPosterId);
      const newSeriesId = Number(newSeriesInfo.lastInsertRowid);

      const seedSnapshot = buildSeedSnapshotFromImage(sourceId);
      const insertItem = db.prepare(
        `INSERT OR REPLACE INTO image_series_items (series_id, image_id, step_order, chat_snapshot_json)
         VALUES (?, ?, ?, ?)`
      );
      insertItem.run(newSeriesId, sourceId, 0, seedSnapshot);
      insertItem.run(newSeriesId, imageId, 1, chatSnapshotJson ?? seedSnapshot);
      return newSeriesId;
    }

    // Case 3: Brand new Conversation image with no prior source image
    if (chatSnapshotJson && chatSnapshotJson.trim()) {
      const existingStandaloneSeries = db
        .prepare(`SELECT series_id FROM image_series_items WHERE image_id = ? LIMIT 1`)
        .get(imageId) as { series_id: number } | undefined;
      if (existingStandaloneSeries) {
        return existingStandaloneSeries.series_id;
      }

      const newSeriesInfo = db
        .prepare(`INSERT INTO image_series (poster_image_id, series_kind) VALUES (NULL, 'iterative')`)
        .run();
      const newSeriesId = Number(newSeriesInfo.lastInsertRowid);
      db.prepare(
        `INSERT OR REPLACE INTO image_series_items (series_id, image_id, step_order, chat_snapshot_json)
         VALUES (?, ?, 0, ?)`
      ).run(newSeriesId, imageId, chatSnapshotJson);
      return newSeriesId;
    }

    return null;
  });

  return tx();
}

/**
 * Enforces exclusive poster favorites within a series without clobbering sibling branched stacks.
 * When `scopedSeriesId` is given, only that stack's `poster_image_id` is updated; shared ancestors
 * that remain the explicit poster of another series keep their `ratings.is_favorite` flag intact.
 */
export function setExclusiveSeriesFavorite(
  imageId: number,
  isFavorite: boolean,
  scopedSeriesId?: number | null
): void {
  const seriesRows = db
    .prepare(
      `SELECT isi.series_id, s.poster_image_id, isi.step_order,
              (SELECT MAX(step_order) FROM image_series_items WHERE series_id = isi.series_id) AS max_step
       FROM image_series_items isi
       JOIN image_series s ON s.id = isi.series_id
       WHERE isi.image_id = ?
       ORDER BY (isi.series_id = COALESCE(?, -1)) DESC,
                (s.poster_image_id = ?) DESC,
                (isi.step_order = max_step) DESC,
                isi.series_id ASC`
    )
    .all(imageId, scopedSeriesId ?? null, imageId) as {
    series_id: number;
    poster_image_id: number | null;
    step_order: number;
    max_step: number;
  }[];

  if (seriesRows.length === 0) return;

  const normalizedScope =
    scopedSeriesId && Number.isInteger(Number(scopedSeriesId)) && Number(scopedSeriesId) > 0
      ? Number(scopedSeriesId)
      : null;

  const tx = db.transaction(() => {
    if (isFavorite) {
      // Only update the explicitly targeted stack (or the primary stack when unscoped) so
      // hearting a shared ancestor never hijacks branched sibling stacks.
      const targetRow =
        (normalizedScope ? seriesRows.find((r) => r.series_id === normalizedScope) : undefined) ||
        seriesRows[0];
      if (!targetRow) return;

      const targetSeriesId = targetRow.series_id;
      db.prepare(
        `UPDATE image_series SET poster_image_id = ?, updated_at = datetime('now') WHERE id = ?`
      ).run(imageId, targetSeriesId);

      // Clear sibling favorites in this stack unless the sibling is still the explicit poster of another stack
      const siblingRows = db
        .prepare(
          `SELECT i.id, i.content_hash
           FROM image_series_items isi
           JOIN images i ON i.id = isi.image_id
           WHERE isi.series_id = ?
             AND isi.image_id != ?
             AND NOT EXISTS (
               SELECT 1 FROM image_series other
               WHERE other.id != ? AND other.poster_image_id = isi.image_id
             )`
        )
        .all(targetSeriesId, imageId, targetSeriesId) as { id: number; content_hash: string }[];

      for (const sib of siblingRows) {
        db.prepare(
          `UPDATE ratings SET is_favorite = 0, favorited_at = NULL WHERE content_hash = ?`
        ).run(sib.content_hash);
      }
    } else {
      db.prepare(
        `UPDATE image_series SET poster_image_id = NULL, updated_at = datetime('now') WHERE poster_image_id = ?`
      ).run(imageId);
    }
  });

  tx();
}
