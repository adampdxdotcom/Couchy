import { db } from '../../db.ts';
import { parseBatchCharacterIds } from '../characterBatchUtils.ts';
import {
  buildUpdatedSeriesChatSnapshot,
  type InspectorSeriesAttachOptions,
} from '../seriesChatSnapshotUtils.ts';
import type { QuickGenChatMessage } from '../../../shared/types.ts';
import { attachGeneratedImageToSeries } from './seriesAttachmentService.ts';
import {
  buildSeedSnapshotFromImage,
  findPrimaryIterativeSeriesForImage,
  getLatestSeriesChatSnapshot,
  parseChatSnapshot,
} from './seriesHelpers.ts';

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
          priorSnapshotRaw = getLatestSeriesChatSnapshot(batchMeta.series_id);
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
          const existingMembership = findPrimaryIterativeSeriesForImage(sourceImageId);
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
  const existingRow = findPrimaryIterativeSeriesForImage(sourceImageId);

  // When continuing an existing stack (including from a middle step), base on the stack's latest chat snapshot
  let baseSnapshotRaw: string | null = existingRow?.chat_snapshot_json ?? null;
  if (existingRow?.series_id) {
    const latestChat = getLatestSeriesChatSnapshot(existingRow.series_id);
    if (latestChat) {
      baseSnapshotRaw = latestChat;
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
