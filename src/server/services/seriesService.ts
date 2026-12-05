import { db } from '../db.ts';
import { parseBatchCharacterIds } from './characterBatchUtils.ts';
import {
  buildUpdatedSeriesChatSnapshot,
  type InspectorSeriesAttachOptions,
} from './seriesChatSnapshotUtils.ts';
import type {
  ImageRecord,
  ImageSeriesItem,
  ImageSeriesKind,
  QuickGenChatMessage,
} from '../../shared/types.ts';
import { normalizeHttpUrl } from '../../shared/utils.ts';

/**
 * Safely parses a JSON-serialized QuickGenChatMessage array stored on an iteration step.
 */
export function parseChatSnapshot(raw: string | null | undefined): QuickGenChatMessage[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (m) =>
          m &&
          (m.role === 'user' || m.role === 'assistant') &&
          typeof m.content === 'string'
      )
      .map((m, idx) => ({
        id: typeof m.id === 'string' && m.id ? m.id : `msg-${idx}`,
        role: m.role as 'user' | 'assistant',
        content: m.content,
        proposedPrompt: typeof m.proposedPrompt === 'string' ? m.proposedPrompt : null,
        selectedLoras: Array.isArray(m.selectedLoras)
          ? m.selectedLoras.map(String).filter(Boolean)
          : undefined,
        excludedLoras: Array.isArray(m.excludedLoras)
          ? m.excludedLoras.map(String).filter(Boolean)
          : undefined,
        ...(m.submitted === true ? { submitted: true } : {}),
        ...(m.excludeFromAgent === true ? { excludeFromAgent: true } : {}),
      }));
  } catch {
    return [];
  }
}

/**
 * Builds a seed conversation snapshot from a standalone image's positive prompt
 * when a non-conversation image becomes step 0 of a new series.
 */
function buildSeedSnapshotFromImage(imageId: number): string | null {
  const row = db
    .prepare('SELECT positive_prompt FROM image_metadata WHERE image_id = ?')
    .get(imageId) as { positive_prompt?: string | null } | undefined;
  const prompt = (row?.positive_prompt || '').trim();
  if (!prompt) return null;
  const seedMessages: QuickGenChatMessage[] = [
    {
      id: `seed-${imageId}`,
      role: 'assistant',
      content: 'Starting prompt from original image:',
      proposedPrompt: prompt,
      submitted: true,
    },
  ];
  return JSON.stringify(seedMessages);
}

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
      const candidates = db
        .prepare(
          `SELECT isi.series_id, isi.step_order,
                  (SELECT MAX(step_order) FROM image_series_items WHERE series_id = isi.series_id) AS max_step
           FROM image_series_items isi
           JOIN image_series s ON s.id = isi.series_id
           WHERE isi.image_id = ?
             AND COALESCE(s.series_kind, 'iterative') != 'multi_shot'
           ORDER BY (isi.step_order = max_step) DESC, isi.series_id DESC`
        )
        .all(sourceId) as { series_id: number; step_order: number; max_step: number }[];
      if (candidates.length > 0) {
        targetSeriesId = candidates[0].series_id;
      }
    }

    // Case 1: Target series exists
    if (targetSeriesId) {
      const seriesRow = db
        .prepare(`SELECT id, series_kind FROM image_series WHERE id = ?`)
        .get(targetSeriesId) as { id: number; series_kind?: string | null } | undefined;

      // Never append or copy parallel sibling shots when branching/upscaling from a multi_shot set
      if (seriesRow?.series_kind === 'multi_shot' && sourceId) {
        targetSeriesId = null;
      }
    }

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
 * Resolves batch series metadata for a generation_item and idempotently attaches
 * its output image to the target/branched series.
 */
export function attachGenerationItemOutputToSeries(itemId: number, imageId: number): number | null {
  if (!itemId || !imageId || imageId <= 0) return null;
  const batchMeta = db
    .prepare(
      `SELECT gb.id AS batch_id, gi.item_index, gi.prompt, gb.total_count, gb.series_id, gb.branch_from_image_id, gb.inspiration_image_id, gb.chat_snapshot_json
       FROM generation_items gi
       JOIN generation_batches gb ON gb.id = gi.batch_id
       WHERE gi.id = ?`
    )
    .get(itemId) as
    | {
        batch_id: number;
        item_index: number;
        prompt: string | null;
        total_count: number;
        series_id: number | null;
        branch_from_image_id: number | null;
        inspiration_image_id: number | null;
        chat_snapshot_json: string | null;
      }
    | undefined;

  if (
    !batchMeta ||
    (!batchMeta.series_id &&
      !batchMeta.branch_from_image_id &&
      !batchMeta.inspiration_image_id &&
      !(batchMeta.chat_snapshot_json && batchMeta.chat_snapshot_json.trim()))
  ) {
    return null;
  }

  // Carry forward & append prompt for non-Agent Quick Gen runs attached to an iterative stack
  let resolvedChatSnapshotJson = batchMeta.chat_snapshot_json;
  if (
    !(resolvedChatSnapshotJson && resolvedChatSnapshotJson.trim()) &&
    (batchMeta.series_id || batchMeta.branch_from_image_id)
  ) {
    let priorSnapshotRaw: string | null = null;
    if (batchMeta.series_id) {
      const seriesRow = db
        .prepare(`SELECT series_kind FROM image_series WHERE id = ?`)
        .get(batchMeta.series_id) as { series_kind?: string | null } | undefined;
      if (seriesRow?.series_kind !== 'multi_shot') {
        if (batchMeta.branch_from_image_id) {
          const branchItem = db
            .prepare(
              `SELECT chat_snapshot_json FROM image_series_items WHERE series_id = ? AND image_id = ? LIMIT 1`
            )
            .get(batchMeta.series_id, batchMeta.branch_from_image_id) as
            | { chat_snapshot_json: string | null }
            | undefined;
          priorSnapshotRaw = branchItem?.chat_snapshot_json ?? null;
        }
        if (!priorSnapshotRaw) {
          const latestItem = db
            .prepare(
              `SELECT chat_snapshot_json FROM image_series_items
               WHERE series_id = ?
                 AND chat_snapshot_json IS NOT NULL
                 AND TRIM(chat_snapshot_json) != ''
               ORDER BY step_order DESC LIMIT 1`
            )
            .get(batchMeta.series_id) as { chat_snapshot_json: string | null } | undefined;
          priorSnapshotRaw = latestItem?.chat_snapshot_json ?? null;
        }
      }
    } else if (batchMeta.branch_from_image_id) {
      const existingIterative = db
        .prepare(
          `SELECT isi.chat_snapshot_json
           FROM image_series_items isi
           JOIN image_series s ON s.id = isi.series_id
           WHERE isi.image_id = ?
             AND COALESCE(s.series_kind, 'iterative') != 'multi_shot'
           ORDER BY isi.series_id DESC LIMIT 1`
        )
        .get(batchMeta.branch_from_image_id) as { chat_snapshot_json: string | null } | undefined;
      priorSnapshotRaw =
        existingIterative?.chat_snapshot_json ??
        buildSeedSnapshotFromImage(batchMeta.branch_from_image_id);
    }

    const baseMessages = parseChatSnapshot(priorSnapshotRaw);
    if (baseMessages.length > 0 && batchMeta.prompt?.trim()) {
      resolvedChatSnapshotJson = buildUpdatedSeriesChatSnapshot({
        baseMessages,
        derivedImageId: imageId,
        nextPrompt: batchMeta.prompt,
        origin: 'quickgen',
      });
    }
  }

  // When an inspiration image occupies step 0, place generated outputs at steps 1..N (preserving shot order)
  const preferredStepOrder = batchMeta.inspiration_image_id
    ? batchMeta.item_index >= 1
      ? batchMeta.item_index
      : 1
    : batchMeta.total_count > 1 && !batchMeta.branch_from_image_id && batchMeta.item_index >= 1
      ? batchMeta.item_index - 1
      : null;

  const resolvedSeriesId = attachGeneratedImageToSeries({
    imageId,
    seriesId: batchMeta.series_id,
    branchFromImageId: batchMeta.branch_from_image_id,
    chatSnapshotJson: resolvedChatSnapshotJson,
    preferredStepOrder,
  });

  // For multi-image Quick Gen batches branching/starting from a single image, route remaining
  // items in the same batch onto the newly created stack instead of creating separate stacks.
  if (resolvedSeriesId && batchMeta.total_count > 1 && resolvedSeriesId !== batchMeta.series_id) {
    db.prepare(
      `UPDATE generation_batches SET series_id = ?, branch_from_image_id = NULL WHERE id = ?`
    ).run(resolvedSeriesId, batchMeta.batch_id);
  }

  return resolvedSeriesId;
}

/**
 * Preserves a failed generation item's conversation history on its target series/source image
 * (so clicking Continue Chat on the stack includes the turn that failed) and returns recovery state
 * for Quick Gen.
 */
export function preserveFailedGenerationConversation(itemId: number): {
  prompt: string;
  characterId: number | null;
  characterIds?: number[];
  aspectRatio: string;
  megapixels: number;
  seriesId: number | null;
  branchFromImageId: number | null;
  chatMessages: QuickGenChatMessage[];
} | null {
  if (!itemId || itemId <= 0) return null;

  const row = db
    .prepare(
      `SELECT
         gi.prompt,
         gb.character_id,
         gb.character_ids_json,
         gb.aspect_ratio,
         gb.megapixels,
         gb.series_id,
         gb.branch_from_image_id,
         gb.chat_snapshot_json
       FROM generation_items gi
       JOIN generation_batches gb ON gb.id = gi.batch_id
       WHERE gi.id = ?`
    )
    .get(itemId) as
    | {
        prompt: string;
        character_id: number | null;
        character_ids_json: string | null;
        aspect_ratio: string | null;
        megapixels: number | null;
        series_id: number | null;
        branch_from_image_id: number | null;
        chat_snapshot_json: string | null;
      }
    | undefined;

  if (!row) return null;

  const chatMessages = parseChatSnapshot(row.chat_snapshot_json);
  let resolvedSeriesId = row.series_id && row.series_id > 0 ? Number(row.series_id) : null;
  const sourceImageId =
    row.branch_from_image_id && row.branch_from_image_id > 0
      ? Number(row.branch_from_image_id)
      : null;

  // If this was a Conversation Mode turn connected to a series or source image, persist the latest chat snapshot on the stack
  if (chatMessages.length > 0 && row.chat_snapshot_json) {
    try {
      const tx = db.transaction(() => {
        if (!resolvedSeriesId && sourceImageId) {
          const existingMembership = db
            .prepare(
              `SELECT isi.series_id,
                      (SELECT MAX(step_order) FROM image_series_items WHERE series_id = isi.series_id) AS max_step
               FROM image_series_items isi
               JOIN image_series s ON s.id = isi.series_id
               WHERE isi.image_id = ?
                 AND COALESCE(s.series_kind, 'iterative') != 'multi_shot'
               ORDER BY (isi.step_order = max_step) DESC, isi.series_id DESC
               LIMIT 1`
            )
            .get(sourceImageId) as { series_id: number } | undefined;
          if (existingMembership) {
            resolvedSeriesId = existingMembership.series_id;
          }
        }

        if (resolvedSeriesId) {
          const targetImageId =
            sourceImageId ||
            (
              db
                .prepare(
                  `SELECT image_id FROM image_series_items WHERE series_id = ? ORDER BY step_order DESC LIMIT 1`
                )
                .get(resolvedSeriesId) as { image_id: number } | undefined
            )?.image_id;

          if (targetImageId) {
            db.prepare(
              `UPDATE image_series_items
               SET chat_snapshot_json = ?
               WHERE series_id = ? AND image_id = ?`
            ).run(row.chat_snapshot_json, resolvedSeriesId, targetImageId);
            db.prepare(`UPDATE image_series SET updated_at = datetime('now') WHERE id = ?`).run(
              resolvedSeriesId
            );
          }
        } else if (sourceImageId) {
          // Source image was standalone when branching into Conversation mode: attach a 1-image series so chat history isn't lost on the card
          const newSeriesId = attachGeneratedImageToSeries({
            imageId: sourceImageId,
            chatSnapshotJson: row.chat_snapshot_json,
          });
          if (newSeriesId) {
            resolvedSeriesId = newSeriesId;
          }
        }
      });
      tx();
    } catch (err) {
      console.warn('Failed to persist failed batch conversation onto series:', err);
    }
  }

  const resolvedCharacterIds = parseBatchCharacterIds(row.character_ids_json, row.character_id);
  return {
    prompt: row.prompt || '',
    characterId: resolvedCharacterIds[0] ?? null,
    ...(resolvedCharacterIds.length > 0 ? { characterIds: resolvedCharacterIds } : {}),
    aspectRatio: row.aspect_ratio || '2:3 (Portrait Photo)',
    megapixels: Number(row.megapixels || 3.0),
    seriesId: resolvedSeriesId,
    branchFromImageId: sourceImageId,
    chatMessages,
  };
}

/**
 * Automatically stacks an upscaled or Inspector-reproduced image onto its source image's
 * iterative series (or creates a new 2-image series `[sourceImageId, derivedImageId]` if standalone
 * or branched from a `multi_shot` set).
 */
export function attachUpscaledImageToSeries(
  sourceImageId: number,
  derivedImageId: number,
  options?: InspectorSeriesAttachOptions
): number | null {
  if (!sourceImageId || !derivedImageId || sourceImageId === derivedImageId) return null;

  // Continue the source image's iterative series (branch off multi_shot sets into a new iterative stack)
  const existingRow = db
    .prepare(
      `SELECT isi.series_id, isi.step_order, isi.chat_snapshot_json,
              (SELECT MAX(step_order) FROM image_series_items WHERE series_id = isi.series_id) AS max_step
       FROM image_series_items isi
       JOIN image_series s ON s.id = isi.series_id
       WHERE isi.image_id = ?
         AND COALESCE(s.series_kind, 'iterative') != 'multi_shot'
       ORDER BY (isi.step_order = max_step) DESC, isi.series_id DESC
       LIMIT 1`
    )
    .get(sourceImageId) as
    | { series_id: number; step_order: number; chat_snapshot_json: string | null }
    | undefined;

  // When continuing an existing stack (including from a middle step), base on the stack's latest chat snapshot
  let baseSnapshotRaw: string | null = existingRow?.chat_snapshot_json ?? null;
  if (existingRow?.series_id) {
    const latestChatRow = db
      .prepare(
        `SELECT chat_snapshot_json
         FROM image_series_items
         WHERE series_id = ?
           AND chat_snapshot_json IS NOT NULL
           AND TRIM(chat_snapshot_json) != ''
         ORDER BY step_order DESC
         LIMIT 1`
      )
      .get(existingRow.series_id) as { chat_snapshot_json: string | null } | undefined;
    if (latestChatRow?.chat_snapshot_json) {
      baseSnapshotRaw = latestChatRow.chat_snapshot_json;
    }
  }
  if (!baseSnapshotRaw) {
    baseSnapshotRaw = buildSeedSnapshotFromImage(sourceImageId);
  }

  let nextChatSnapshotJson = baseSnapshotRaw;
  if (options) {
    const baseMessages = parseChatSnapshot(baseSnapshotRaw);
    const sourcePrompt =
      options.sourcePrompt !== undefined
        ? options.sourcePrompt
        : (
            db
              .prepare('SELECT positive_prompt FROM image_metadata WHERE image_id = ?')
              .get(sourceImageId) as { positive_prompt?: string | null } | undefined
          )?.positive_prompt ?? null;
    const nextPrompt =
      options.nextPrompt !== undefined
        ? options.nextPrompt
        : (
            db
              .prepare('SELECT positive_prompt FROM image_metadata WHERE image_id = ?')
              .get(derivedImageId) as { positive_prompt?: string | null } | undefined
          )?.positive_prompt ?? null;

    nextChatSnapshotJson = buildUpdatedSeriesChatSnapshot({
      baseMessages,
      derivedImageId,
      sourcePrompt,
      nextPrompt,
      changedStats: options.changedStats,
      noteOverride: options.noteOverride,
      origin: 'inspector',
    });
  }

  return attachGeneratedImageToSeries({
    imageId: derivedImageId,
    seriesId: existingRow?.series_id ?? null,
    branchFromImageId: existingRow?.series_id ? null : sourceImageId,
    chatSnapshotJson: nextChatSnapshotJson,
  });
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

interface RawSeriesMemberRow {
  series_id: number;
  series_kind: string | null;
  poster_image_id: number | null;
  image_id: number;
  step_order: number;
  chat_snapshot_json?: string | null;
  has_chat?: number;
  item_created_at: string;
  filename: string;
  content_hash: string;
  width: number;
  height: number;
  is_missing: number;
  is_uploaded_reference: number;
  provenance_json?: string | null;
  is_favorite: number;
  rating: number;
  is_rejected: number;
  is_archived: number;
}

function normalizeSeriesKind(raw: string | null | undefined): ImageSeriesKind {
  return raw === 'multi_shot' ? 'multi_shot' : 'iterative';
}

function extractInspirationSourceUrl(rawProvenance: string | null | undefined): string | null {
  if (!rawProvenance || !rawProvenance.trim()) return null;
  try {
    const parsed = JSON.parse(rawProvenance);
    return normalizeHttpUrl(parsed?.sourceUrl);
  } catch {
    return null;
  }
}

function buildSeriesItemRecord(
  r: RawSeriesMemberRow,
  includeChatSnapshot = true
): ImageSeriesItem {
  const hashParam = r.content_hash ? `?h=${String(r.content_hash).slice(0, 12)}` : '';
  const chatSnapshot = includeChatSnapshot ? parseChatSnapshot(r.chat_snapshot_json) : [];
  const hasChat = includeChatSnapshot ? chatSnapshot.length > 0 : Boolean(r.has_chat);
  const isUploadedReference = Boolean(r.is_uploaded_reference);
  return {
    seriesId: r.series_id,
    imageId: r.image_id,
    stepOrder: r.step_order,
    filename: r.filename,
    thumbnailUrl: `/api/images/${r.image_id}/thumbnail${hashParam}`,
    originalUrl: `/api/images/${r.image_id}/file`,
    width: r.width,
    height: r.height,
    isFavorite: Boolean(r.is_favorite),
    rating: Number(r.rating || 0),
    createdAt: r.item_created_at,
    hasChat,
    chatSnapshot,
    isUploadedReference,
    inspirationSourceUrl: isUploadedReference
      ? extractInspirationSourceUrl(r.provenance_json)
      : null,
    isRejected: Boolean(r.is_rejected),
    isArchived: Boolean(r.is_archived),
  };
}

/**
 * Enriches a single hydrated ImageRecord (for GET /api/images/:id) with its series items and chat snapshot.
 */
export function enrichSingleImageWithSeries(
  img: ImageRecord,
  preferredSeriesId?: number | null
): ImageRecord {
  const memberships = db
    .prepare(
      `SELECT isi.series_id, isi.step_order, s.poster_image_id, s.series_kind,
              (SELECT MAX(step_order) FROM image_series_items WHERE series_id = isi.series_id) AS max_step
       FROM image_series_items isi
       JOIN image_series s ON s.id = isi.series_id
       WHERE isi.image_id = ?
       ORDER BY (isi.series_id = COALESCE(?, -1)) DESC,
                (s.poster_image_id = ?) DESC,
                (isi.step_order = max_step) DESC,
                isi.series_id DESC`
    )
    .all(img.id, preferredSeriesId ?? null, img.id) as {
    series_id: number;
    step_order: number;
    poster_image_id: number | null;
    series_kind: string | null;
    max_step: number;
  }[];

  if (memberships.length === 0) {
    return {
      ...img,
      seriesId: null,
      seriesKind: 'iterative',
      seriesCount: 1,
      seriesItems: [],
      hasChat: false,
      chatSnapshot: [],
    };
  }

  const chosenSeriesId = memberships[0].series_id;
  const chosenSeriesKind = normalizeSeriesKind(memberships[0].series_kind);
  const memberRows = db
    .prepare(
      `SELECT
         isi.series_id, s.series_kind, s.poster_image_id, isi.image_id, isi.step_order,
         isi.chat_snapshot_json, isi.created_at AS item_created_at,
         i.filename, i.content_hash, i.width, i.height, i.is_missing,
         COALESCE(i.is_uploaded_reference, 0) AS is_uploaded_reference,
         im.provenance_json,
         COALESCE(r.is_favorite, 0) AS is_favorite,
         COALESCE(r.rating, 0) AS rating,
         COALESCE(r.is_rejected, 0) AS is_rejected,
         COALESCE(r.is_archived, 0) AS is_archived
       FROM image_series_items isi
       JOIN image_series s ON s.id = isi.series_id
       JOIN images i ON i.id = isi.image_id
       LEFT JOIN image_metadata im ON im.image_id = i.id
       LEFT JOIN ratings r ON r.content_hash = i.content_hash
       WHERE isi.series_id = ? AND i.is_missing = 0
       ORDER BY isi.step_order ASC`
    )
    .all(chosenSeriesId) as RawSeriesMemberRow[];

  const seriesItems = memberRows.map((r) => buildSeriesItemRecord(r, true));
  const matchingItem = seriesItems.find((si) => si.imageId === img.id);

  return {
    ...img,
    seriesId: chosenSeriesId,
    seriesKind: chosenSeriesKind,
    seriesCount: seriesItems.length,
    seriesItems,
    hasChat: Boolean(matchingItem?.hasChat),
    chatSnapshot: matchingItem?.chatSnapshot || [],
  };
}

/**
 * Collapses image series in a gallery pool so that each series is represented by a single card:
 * - The hearted (`isFavorite`) / `poster_image_id` member if one exists in the active pool
 * - Otherwise the most recent (`MAX(step_order)`) member in the active pool.
 * Standalone images not in any series are returned as-is.
 * Uses a lightweight `hasChat` flag instead of parsing full `chat_snapshot_json` transcripts.
 */
export function collapseSeriesInGalleryPool(pool: ImageRecord[]): ImageRecord[] {
  if (pool.length === 0) return [];

  const allSeriesMemberRows = db
    .prepare(
      `SELECT
         isi.series_id, s.series_kind, s.poster_image_id, isi.image_id, isi.step_order,
         (isi.chat_snapshot_json IS NOT NULL
          AND TRIM(isi.chat_snapshot_json) != ''
          AND TRIM(isi.chat_snapshot_json) != '[]') AS has_chat,
         isi.created_at AS item_created_at,
         i.filename, i.content_hash, i.width, i.height, i.is_missing,
         COALESCE(i.is_uploaded_reference, 0) AS is_uploaded_reference,
         im.provenance_json,
         COALESCE(r.is_favorite, 0) AS is_favorite,
         COALESCE(r.rating, 0) AS rating,
         COALESCE(r.is_rejected, 0) AS is_rejected,
         COALESCE(r.is_archived, 0) AS is_archived
       FROM image_series_items isi
       JOIN image_series s ON s.id = isi.series_id
       JOIN images i ON i.id = isi.image_id
       LEFT JOIN image_metadata im ON im.image_id = i.id
       LEFT JOIN ratings r ON r.content_hash = i.content_hash
       WHERE i.is_missing = 0
       ORDER BY isi.series_id ASC, isi.step_order ASC`
    )
    .all() as RawSeriesMemberRow[];

  if (allSeriesMemberRows.length === 0) {
    return pool;
  }

  const poolById = new Map<number, ImageRecord>();
  for (const img of pool) {
    poolById.set(img.id, img);
  }

  const membersBySeries = new Map<number, RawSeriesMemberRow[]>();
  const imageIdsInAnySeries = new Set<number>();
  const seriesCountByImageId = new Map<number, number>();

  for (const row of allSeriesMemberRows) {
    imageIdsInAnySeries.add(row.image_id);
    seriesCountByImageId.set(row.image_id, (seriesCountByImageId.get(row.image_id) ?? 0) + 1);
    const list = membersBySeries.get(row.series_id);
    if (list) list.push(row);
    else membersBySeries.set(row.series_id, [row]);
  }

  const result: ImageRecord[] = [];

  // 1. Add all standalone images (not part of any series)
  for (const img of pool) {
    if (!imageIdsInAnySeries.has(img.id)) {
      result.push({
        ...img,
        seriesId: null,
        seriesCount: 1,
      });
    }
  }

  // 2. For each series, select its single representative card from the visible pool
  for (const [seriesId, members] of membersBySeries.entries()) {
    const visibleMembers = members.filter((m) => poolById.has(m.image_id));
    if (visibleMembers.length === 0) continue;

    const posterId = members[0]?.poster_image_id ?? null;
    // Prefer this stack's explicit poster_image_id; when unset (e.g. newly branched stack),
    // only fall back to an is_favorite image exclusive to this stack so shared hearted ancestors
    // never hijack a branched stack's cover.
    const posterMember =
      (posterId
        ? visibleMembers.find((m) => m.image_id === posterId && Boolean(m.is_favorite))
        : undefined) ||
      (!posterId
        ? [...visibleMembers]
            .reverse()
            .find(
              (m) => Boolean(m.is_favorite) && (seriesCountByImageId.get(m.image_id) ?? 0) <= 1
            )
        : undefined) ||
      visibleMembers[visibleMembers.length - 1];

    const baseRecord = poolById.get(posterMember.image_id);
    if (!baseRecord) continue;

    const seriesItems = members.map((r) => buildSeriesItemRecord(r, false));
    const repItem = seriesItems.find((si) => si.imageId === posterMember.image_id);
    const seriesKind = normalizeSeriesKind(members[0]?.series_kind);

    let mergedShareSummary = baseRecord.civitaiShareSummary ?? null;
    let latestFileMtime = baseRecord.fileMtime;
    for (const m of visibleMembers) {
      const rec = poolById.get(m.image_id);
      if (rec && rec.fileMtime > latestFileMtime) {
        latestFileMtime = rec.fileMtime;
      }
      const s = rec?.civitaiShareSummary;
      if (!s) continue;
      if (!mergedShareSummary) {
        mergedShareSummary = { ...s };
      } else {
        const rank = (status: string) =>
          status === 'published' ? 3 : status === 'scheduled' ? 2 : 1;
        const incomingWins = rank(s.status) > rank(mergedShareSummary.status);
        const nextStatus = incomingWins ? s.status : mergedShareSummary.status;
        mergedShareSummary = {
          status: nextStatus,
          scheduledAt:
            nextStatus === 'scheduled'
              ? incomingWins
                ? s.scheduledAt ?? null
                : mergedShareSummary.scheduledAt ?? s.scheduledAt ?? null
              : null,
          totalDrafts: Math.max(mergedShareSummary.totalDrafts, s.totalDrafts),
          publishedCount: Math.max(mergedShareSummary.publishedCount, s.publishedCount),
          reactionCount: Math.max(mergedShareSummary.reactionCount, s.reactionCount),
          commentCount: Math.max(mergedShareSummary.commentCount, s.commentCount),
          hasActivity: mergedShareSummary.hasActivity || s.hasActivity,
          hasUnseenActivity: mergedShareSummary.hasUnseenActivity || s.hasUnseenActivity,
          primaryUrl: incomingWins ? s.primaryUrl : mergedShareSummary.primaryUrl,
        };
      }
    }

    // Use the latest member's fileMtime so stacks with an older hearted cover still sort by newest activity
    result.push({
      ...baseRecord,
      fileMtime: latestFileMtime,
      seriesId,
      seriesKind,
      seriesCount: seriesItems.length,
      seriesItems,
      hasChat: Boolean(repItem?.hasChat),
      chatSnapshot: [],
      civitaiShareSummary: mergedShareSummary,
    });
  }

  return result;
}
