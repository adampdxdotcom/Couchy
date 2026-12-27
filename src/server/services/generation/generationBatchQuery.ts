import { db } from '../../db.ts';
import { parseBatchCharacterIds } from '../characterBatchUtils.ts';
import { parseBatchTagsJson } from './generationBatchTagsService.ts';
import type { GenerationBatchRecord } from '../../../shared/types.ts';

/**
 * Lists recent generation batches with their individual item records and resolved thumbnails.
 */
export function listGenerationBatches(limit = 20): GenerationBatchRecord[] {
  const batchRows = db
    .prepare(
      `SELECT gb.*, c.name as character_name, w.name as workflow_name
       FROM generation_batches gb
       LEFT JOIN characters c ON c.id = gb.character_id
       LEFT JOIN workflows w ON w.id = gb.workflow_id
       ORDER BY gb.id DESC
       LIMIT ?`
    )
    .all(limit) as any[];

  const allCharIds = new Set<number>();
  const batchCharIdsMap = new Map<number, number[]>();
  for (const b of batchRows) {
    const ids = parseBatchCharacterIds(b.character_ids_json, b.character_id);
    batchCharIdsMap.set(b.id, ids);
    for (const id of ids) allCharIds.add(id);
  }

  const charNameById = new Map<number, string>();
  if (allCharIds.size > 0) {
    const idsList = Array.from(allCharIds);
    const placeholders = idsList.map(() => '?').join(',');
    for (const row of db
      .prepare(`SELECT id, name FROM characters WHERE id IN (${placeholders})`)
      .all(...idsList) as { id: number; name: string }[]) {
      charNameById.set(row.id, row.name);
    }
  }

  const itemStmt = db.prepare(
    `SELECT gi.*, i.id as resolved_image_id
     FROM generation_items gi
     LEFT JOIN images i ON i.id = gi.output_image_id
     WHERE gi.batch_id = ?
     ORDER BY gi.item_index ASC`
  );

  return batchRows.map((b) => {
    const items = (itemStmt.all(b.id) as any[]).map((it) => ({
      id: it.id,
      batchId: it.batch_id,
      itemIndex: it.item_index,
      prompt: it.prompt,
      negativePrompt: it.negative_prompt || '',
      seed: it.seed,
      comfyuiPromptId: it.comfyui_prompt_id,
      status: it.status,
      errorMessage: it.error_message,
      outputImageId: it.resolved_image_id || null,
      outputThumbnailUrl: it.resolved_image_id
        ? `/api/images/${it.resolved_image_id}/thumbnail`
        : null,
      createdAt: it.created_at,
      completedAt: it.completed_at,
    }));

    const resolvedCharIds = batchCharIdsMap.get(b.id) || [];
    const resolvedNames = resolvedCharIds
      .map((id) => charNameById.get(id))
      .filter((name): name is string => Boolean(name));

    const resolvedTags = parseBatchTagsJson(b.tags_json);

    return {
      id: b.id,
      characterId: resolvedCharIds[0] ?? b.character_id ?? null,
      ...(resolvedCharIds.length > 0 ? { characterIds: resolvedCharIds } : {}),
      characterName: resolvedNames.length > 0 ? resolvedNames.join(' · ') : b.character_name || null,
      workflowId: b.workflow_id,
      workflowName: b.workflow_name || null,
      themeTitle: b.theme_title || null,
      mode: b.mode,
      totalCount: b.total_count,
      aspectRatio: b.aspect_ratio || '2:3 (Portrait Photo)',
      megapixels: Number(b.megapixels ?? 1.0),
      width: b.width,
      height: b.height,
      ...(resolvedTags.length > 0 ? { tags: resolvedTags } : {}),
      createdAt: b.created_at,
      items,
    };
  });
}

/**
 * Refreshes timestamps on remaining pending slots while background prompt generation is active
 * so live ghost-card tracking does not treat multi-shot LLM waits as orphaned jobs.
 */
export function touchBatchPendingItems(batchId: number): void {
  if (!db.open || batchId <= 0) return;
  db.prepare(
    `UPDATE generation_items
     SET created_at = datetime('now')
     WHERE batch_id = ? AND status = 'pending'`
  ).run(batchId);
}

/**
 * Checks whether a pre-allocated progressive batch slot is still pending (not individually cancelled).
 */
export function isPendingGenerationItemActive(itemId: number): boolean {
  if (!db.open || itemId <= 0) return false;
  const row = db
    .prepare(`SELECT status FROM generation_items WHERE id = ?`)
    .get(itemId) as { status?: string } | undefined;
  return row?.status === 'pending';
}
