import { db } from '../../db.ts';
import type { QueuedGhostCardItem } from '../../../shared/types.ts';
import {
  isBatchCancelled,
  isPromptActiveOrFinishedInComfy,
  isPromptRecentlySubmitted,
  liveMonitorState,
  resolvePromptProgressState,
} from './liveMonitorState.ts';
import { parseLoraNamesJson, toIsoUtc } from './promptGraphUtils.ts';
import { resolveSeriesTargetForJob } from './seriesTargetResolver.ts';
import { parseBatchCharacterIds } from '../characterBatchUtils.ts';

/**
 * Checks whether an uncompleted DB row is orphaned/stale per prompt ID so an unrelated
 * running ComfyUI job never resurrects old unfinished rows as fake 'Pending' ghosts.
 */
function isStaleOrphanedGhostRow(
  status: string,
  hasOutput: boolean,
  pid: string | null,
  ageSeconds: number,
  hasActiveSiblingInBatch = false
): boolean {
  if (status === 'completed' || hasOutput) return false;
  if (isPromptActiveOrFinishedInComfy(pid) || isPromptRecentlySubmitted(pid)) return false;

  // Submitted job with a prompt_id: once we have a live /queue snapshot from ComfyUI,
  // any prompt_id absent from running/pending/finished past the 20s submit grace window
  // is gone from ComfyUI even if another unrelated job is currently running.
  if (pid) {
    if (liveMonitorState.online && liveMonitorState.lastQueueFetchMs > 0 && ageSeconds > 20) {
      return true;
    }
    return ageSeconds > 45 && liveMonitorState.runningCount === 0 && liveMonitorState.queuedCount === 0;
  }

  // Unsubmitted pending slot (e.g. progressive multi-shot LLM batch): keep while a sibling in the
  // same batch is actively tracked in ComfyUI, otherwise expire if stuck or idle.
  if (hasActiveSiblingInBatch) return false;
  if (ageSeconds > 180) return true;
  return ageSeconds > 45 && liveMonitorState.runningCount === 0 && liveMonitorState.queuedCount === 0;
}

/**
 * 1. Collects generation batch items both collapsed (1 representative ghost card per batch
 *    for the Gallery grid) and expanded (every active/queued shot individually for the Queue tab).
 */
function collectGenerationBatchItems(seenPromptIds: Set<string>): {
  ghostItems: QueuedGhostCardItem[];
  queueItems: QueuedGhostCardItem[];
} {
  const rows = db
    .prepare(
      `
      SELECT
        gi.id AS item_id,
        gi.batch_id,
        gi.item_index,
        gi.prompt,
        gi.comfyui_prompt_id,
        gi.status,
        gi.output_image_id,
        gi.created_at,
        gi.completed_at,
        (strftime('%s', 'now') - strftime('%s', gi.created_at)) AS age_seconds,
        gb.total_count,
        gb.width,
        gb.height,
        gb.checkpoint_name,
        gb.lora_count,
        gb.lora_names_json,
        gb.character_id,
        gb.character_ids_json,
        gb.series_id,
        gb.branch_from_image_id,
        c.name AS character_name,
        w.name AS workflow_name
      FROM generation_items gi
      JOIN generation_batches gb ON gb.id = gi.batch_id
      LEFT JOIN characters c ON c.id = gb.character_id
      LEFT JOIN workflows w ON w.id = gb.workflow_id
      WHERE
        (
          gi.status IN ('pending', 'submitted')
          AND gi.created_at >= datetime('now', '-30 minutes')
        )
        OR (
          gi.status = 'completed'
          AND gi.completed_at >= datetime('now', '-25 seconds')
        )
      ORDER BY gi.batch_id DESC, gi.item_index ASC
    `
    )
    .all() as any[];

  // Identify batches that have at least one live prompt in ComfyUI so progressive pending siblings stay visible
  const activeComfyBatchIds = new Set<number>();
  for (const r of rows) {
    const pid: string | null = r.comfyui_prompt_id || null;
    if (isPromptActiveOrFinishedInComfy(pid) || isPromptRecentlySubmitted(pid)) {
      activeComfyBatchIds.add(Number(r.batch_id));
    }
  }

  const validRowsByBatch = new Map<number, any[]>();
  const validSubmittedRows: any[] = [];
  for (const r of rows) {
    const bid = Number(r.batch_id);
    if (isBatchCancelled(bid)) continue;

    const pid: string | null = r.comfyui_prompt_id || null;
    if (
      isStaleOrphanedGhostRow(
        r.status,
        Boolean(r.output_image_id),
        pid,
        Number(r.age_seconds ?? 0),
        activeComfyBatchIds.has(bid)
      )
    ) {
      continue;
    }
    if (pid) seenPromptIds.add(pid);
    if (r.status === 'submitted' && !r.output_image_id) {
      validSubmittedRows.push(r);
    }

    const list = validRowsByBatch.get(bid);
    if (list) list.push(r);
    else validRowsByBatch.set(bid, [r]);
  }

  const oldestSubmittedItemId =
    validSubmittedRows.length > 0
      ? [...validSubmittedRows].sort((a, b) =>
          a.batch_id !== b.batch_id ? a.batch_id - b.batch_id : a.item_index - b.item_index
        )[0].item_id
      : null;

  // Look up finished (completed/failed) and cancelled counts per active batch
  const finishedCountByBatch = new Map<number, number>();
  const cancelledBatchSet = new Set<number>();
  if (validRowsByBatch.size > 0) {
    const batchIds = Array.from(validRowsByBatch.keys());
    const placeholders = batchIds.map(() => '?').join(',');
    const countRows = db
      .prepare(
        `SELECT
           batch_id,
           SUM(CASE WHEN status IN ('completed', 'failed') THEN 1 ELSE 0 END) AS cnt,
           SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled_cnt
         FROM generation_items
         WHERE batch_id IN (${placeholders})
         GROUP BY batch_id`
      )
      .all(...batchIds) as { batch_id: number; cnt: number; cancelled_cnt: number }[];
    for (const cr of countRows) {
      const bId = Number(cr.batch_id);
      finishedCountByBatch.set(bId, Number(cr.cnt || 0));
      if (Number(cr.cancelled_cnt || 0) > 0) {
        cancelledBatchSet.add(bId);
      }
    }
  }

  // Pre-resolve character names for any multi-character batches
  const allGhostCharIds = new Set<number>();
  for (const batchRows of validRowsByBatch.values()) {
    const sample = batchRows[0];
    if (!sample) continue;
    for (const cid of parseBatchCharacterIds(sample.character_ids_json, sample.character_id)) {
      allGhostCharIds.add(cid);
    }
  }
  const ghostCharNameById = new Map<number, string>();
  if (allGhostCharIds.size > 0) {
    const idList = Array.from(allGhostCharIds);
    const placeholders = idList.map(() => '?').join(',');
    for (const cRow of db
      .prepare(`SELECT id, name FROM characters WHERE id IN (${placeholders})`)
      .all(...idList) as { id: number; name: string }[]) {
      ghostCharNameById.set(cRow.id, cRow.name);
    }
  }

  const buildBatchItem = (
    row: any,
    bid: number,
    batchTotalCount: number,
    batchCurrentNumber: number
  ): QueuedGhostCardItem => {
    const pid: string | null = row.comfyui_prompt_id || null;
    const { cardState, progressPercent } = resolvePromptProgressState(
      pid,
      row.status,
      Boolean(row.output_image_id),
      row.item_id === oldestSubmittedItemId
    );
    const queueMeta = pid ? liveMonitorState.queuePromptMetaMap.get(pid) : undefined;
    const outputImgId = row.output_image_id ? Number(row.output_image_id) : null;
    const seriesTarget = resolveSeriesTargetForJob(
      row.series_id ? Number(row.series_id) : null,
      row.branch_from_image_id ? Number(row.branch_from_image_id) : null,
      outputImgId
    );
    const batchLoraNames = parseLoraNamesJson(row.lora_names_json);
    const resolvedCharIds = parseBatchCharacterIds(row.character_ids_json, row.character_id);
    const resolvedCharNames = resolvedCharIds
      .map((id) => ghostCharNameById.get(id))
      .filter((n): n is string => Boolean(n));

    return {
      itemId: Number(row.item_id),
      batchId: bid,
      itemIndex: Number(row.item_index),
      comfyuiPromptId: pid,
      prompt: row.prompt || '',
      state: cardState,
      progressPercent,
      width: Number(row.width || 1024),
      height: Number(row.height || 1536),
      checkpointName: row.checkpoint_name || queueMeta?.checkpointName || null,
      workflowName: row.workflow_name || null,
      loraCount: Number(row.lora_count || batchLoraNames?.length || queueMeta?.loraCount || 0),
      loraNames: batchLoraNames || queueMeta?.loraNames || undefined,
      characterId: resolvedCharIds[0] ?? (row.character_id ? Number(row.character_id) : null),
      ...(resolvedCharIds.length > 0 ? { characterIds: resolvedCharIds } : {}),
      characterName:
        resolvedCharNames.length > 0 ? resolvedCharNames.join(' · ') : row.character_name || null,
      outputImageId: outputImgId,
      targetSeriesId: seriesTarget.targetSeriesId,
      targetImageId: seriesTarget.targetImageId,
      isBranchSplit: seriesTarget.isBranchSplit,
      batchTotalCount,
      batchCurrentNumber,
      createdAt: toIsoUtc(row.created_at),
    };
  };

  const ghostItems: QueuedGhostCardItem[] = [];
  const queueItems: QueuedGhostCardItem[] = [];
  for (const [bid, batchRows] of validRowsByBatch.entries()) {
    const activeRows = batchRows.filter((r) => r.status !== 'completed' && !r.output_image_id);
    if (activeRows.length === 0 && (isBatchCancelled(bid) || cancelledBatchSet.has(bid))) {
      continue;
    }
    const chosen =
      activeRows.length > 0
        ? activeRows.find((r) => {
            const p: string | null = r.comfyui_prompt_id || null;
            return Boolean(
              p &&
                (liveMonitorState.runningPromptIds.has(p) ||
                  liveMonitorState.promptProgressMap.has(p) ||
                  liveMonitorState.finishedPromptIds.has(p))
            );
          }) || activeRows[0]
        : batchRows[batchRows.length - 1];

    const batchTotalCount = Math.max(1, Number(chosen.total_count || 1));
    const finishedInBatch = finishedCountByBatch.get(bid) ?? 0;
    const collapsedCurrentNumber =
      batchTotalCount > 1
        ? Math.min(batchTotalCount, activeRows.length > 0 ? finishedInBatch + 1 : batchTotalCount)
        : 1;

    ghostItems.push(buildBatchItem(chosen, bid, batchTotalCount, collapsedCurrentNumber));

    // Queue list expands every active shot individually (or the finishing shot while indexing)
    const rowsForQueue = activeRows.length > 0 ? activeRows : [chosen];
    for (const row of rowsForQueue) {
      queueItems.push(buildBatchItem(row, bid, batchTotalCount, Number(row.item_index || 1)));
    }
  }

  return { ghostItems, queueItems };
}

/**
 * 2. Collects active or recently completed reproduction_jobs (Inspector / Workflow Library runs).
 */
function collectReproductionJobGhosts(
  seenPromptIds: Set<string>,
  existingCount: number
): QueuedGhostCardItem[] {
  const reproRows = db
    .prepare(
      `
      SELECT
        rj.id AS job_id,
        rj.source_image_id,
        rj.workflow_id,
        rj.comfyui_prompt_id,
        rj.status,
        rj.output_image_ids_json,
        rj.submitted_at,
        rj.completed_at,
        (strftime('%s', 'now') - strftime('%s', rj.submitted_at)) AS age_seconds,
        i.width AS img_width,
        i.height AS img_height,
        im.positive_prompt AS img_prompt,
        im.checkpoint_name AS img_checkpoint,
        w.name AS workflow_name,
        (
          SELECT COUNT(*) FROM image_models imod
          WHERE imod.image_id = rj.source_image_id AND imod.model_type = 'lora'
        ) AS img_lora_count,
        (
          SELECT json_group_array(imod.model_name) FROM image_models imod
          WHERE imod.image_id = rj.source_image_id AND imod.model_type = 'lora'
        ) AS img_lora_names_json,
        (
          SELECT ic.character_id FROM image_characters ic
          WHERE ic.image_id = rj.source_image_id AND ic.status = 'confirmed'
          LIMIT 1
        ) AS char_id,
        (
          SELECT c.name FROM image_characters ic
          JOIN characters c ON c.id = ic.character_id
          WHERE ic.image_id = rj.source_image_id AND ic.status = 'confirmed'
          LIMIT 1
        ) AS char_name
      FROM reproduction_jobs rj
      LEFT JOIN images i ON i.id = rj.source_image_id
      LEFT JOIN image_metadata im ON im.image_id = rj.source_image_id
      LEFT JOIN workflows w ON w.id = rj.workflow_id
      WHERE
        (
          rj.status IN ('queued', 'running')
          AND rj.submitted_at >= datetime('now', '-30 minutes')
        )
        OR (
          rj.status = 'completed'
          AND rj.completed_at >= datetime('now', '-25 seconds')
        )
      ORDER BY rj.id DESC
    `
    )
    .all() as any[];

  // Filter valid rows first so fallback selection picks the oldest active reproduction job, not the newest
  const validReproEntries: Array<{ rj: any; pid: string | null; outputImageId: number | null }> = [];
  for (const rj of reproRows) {
    const pid: string | null = rj.comfyui_prompt_id || null;
    if (pid && seenPromptIds.has(pid)) continue;

    let outputImageId: number | null = null;
    try {
      const parsedIds = JSON.parse(rj.output_image_ids_json || '[]');
      if (Array.isArray(parsedIds) && parsedIds.length > 0) {
        outputImageId = Number(parsedIds[0]);
      }
    } catch {
      outputImageId = null;
    }

    if (
      isStaleOrphanedGhostRow(rj.status, Boolean(outputImageId), pid, Number(rj.age_seconds ?? 0))
    ) {
      continue;
    }
    if (pid) seenPromptIds.add(pid);
    validReproEntries.push({ rj, pid, outputImageId });
  }

  const activeReproJobIds = validReproEntries
    .filter((entry) => entry.rj.status !== 'completed' && !entry.outputImageId)
    .map((entry) => Number(entry.rj.job_id));
  const oldestActiveReproJobId =
    activeReproJobIds.length > 0 ? Math.min(...activeReproJobIds) : null;

  const items: QueuedGhostCardItem[] = [];
  for (const { rj, pid, outputImageId } of validReproEntries) {
    const queueMeta = pid ? liveMonitorState.queuePromptMetaMap.get(pid) : undefined;
    const { cardState, progressPercent } = resolvePromptProgressState(
      pid,
      rj.status,
      Boolean(outputImageId),
      existingCount === 0 && oldestActiveReproJobId !== null && Number(rj.job_id) === oldestActiveReproJobId
    );
    const reproLoraNames = queueMeta?.loraNames || parseLoraNamesJson(rj.img_lora_names_json);
    const seriesTarget = rj.source_image_id
      ? resolveSeriesTargetForJob(null, Number(rj.source_image_id), outputImageId, true)
      : { targetSeriesId: null, targetImageId: null, isBranchSplit: false };

    items.push({
      itemId: 1_000_000 + Number(rj.job_id),
      batchId: 1_000_000 + Number(rj.job_id),
      itemIndex: 1,
      comfyuiPromptId: pid,
      prompt: queueMeta?.prompt || rj.img_prompt || rj.workflow_name || `Workflow Run #${rj.job_id}`,
      state: cardState,
      progressPercent,
      width: Number(queueMeta?.width || rj.img_width || 1024),
      height: Number(queueMeta?.height || rj.img_height || 1536),
      checkpointName: queueMeta?.checkpointName || rj.img_checkpoint || null,
      workflowName: rj.workflow_name || null,
      loraCount: Number(queueMeta?.loraCount ?? rj.img_lora_count ?? 0),
      loraNames: reproLoraNames,
      characterId: rj.char_id ? Number(rj.char_id) : null,
      characterName: rj.char_name || null,
      outputImageId,
      targetSeriesId: seriesTarget.targetSeriesId,
      targetImageId: seriesTarget.targetImageId,
      isBranchSplit: seriesTarget.isBranchSplit,
      createdAt: toIsoUtc(rj.submitted_at),
    });
  }

  return items;
}

/**
 * 3. Collects any untracked/external ComfyUI jobs (including upscales) present in /queue.
 */
function collectExternalQueueGhosts(
  seenPromptIds: Set<string>,
  existingCount: number
): QueuedGhostCardItem[] {
  const liveQueuePromptIds = [
    ...Array.from(liveMonitorState.runningPromptIds),
    ...Array.from(liveMonitorState.pendingPromptIds),
  ];
  const items: QueuedGhostCardItem[] = [];
  let externalIdx = 1;

  for (const pid of liveQueuePromptIds) {
    if (seenPromptIds.has(pid)) continue;
    seenPromptIds.add(pid);

    const queueMeta = liveMonitorState.queuePromptMetaMap.get(pid);
    const regMeta = liveMonitorState.queuePromptSeriesMap.get(pid);
    const seriesTarget = regMeta
      ? resolveSeriesTargetForJob(
          regMeta.targetSeriesId ?? null,
          regMeta.sourceImageId,
          null,
          Boolean(regMeta.isUpscale)
        )
      : { targetSeriesId: null, targetImageId: null, isBranchSplit: false };

    const { cardState, progressPercent } = resolvePromptProgressState(
      pid,
      'submitted',
      false,
      existingCount + items.length === 0 && liveMonitorState.runningPromptIds.has(pid)
    );

    // Hash prompt_id into a stable numeric itemId
    let numericHash = 2_000_000 + externalIdx++;
    for (let i = 0; i < pid.length; i++) {
      numericHash = (numericHash * 31 + pid.charCodeAt(i)) % 900_000_000;
    }

    items.push({
      itemId: numericHash,
      batchId: numericHash,
      itemIndex: externalIdx - 1,
      comfyuiPromptId: pid,
      prompt: regMeta?.prompt || queueMeta?.prompt || 'ComfyUI Workflow Job',
      state: cardState,
      progressPercent,
      width: regMeta?.width || queueMeta?.width || 1024,
      height: regMeta?.height || queueMeta?.height || 1536,
      checkpointName: queueMeta?.checkpointName || (regMeta ? '4x-ESRGAN Upscale' : 'ComfyUI Workflow'),
      workflowName: regMeta ? '4x-ESRGAN Upscale' : 'ComfyUI Workflow',
      loraCount: queueMeta?.loraCount || 0,
      loraNames: queueMeta?.loraNames || undefined,
      characterId: regMeta?.characterId ?? null,
      characterName: regMeta?.characterName ?? null,
      outputImageId: null,
      targetSeriesId: seriesTarget.targetSeriesId,
      targetImageId: seriesTarget.targetImageId,
      isBranchSplit: seriesTarget.isBranchSplit,
      createdAt: new Date(queueMeta?.firstSeenMs || regMeta?.registeredAtMs || Date.now()).toISOString(),
    });
  }

  return items;
}

/**
 * Builds both the collapsed Gallery ghost cards (1 per batch) and the expanded Queue list
 * (every active/queued shot individually) from `generation_items`, `reproduction_jobs`,
 * and direct ComfyUI `/queue` jobs.
 */
export function getActiveGhostAndQueueItems(): {
  ghostItems: QueuedGhostCardItem[];
  queueItems: QueuedGhostCardItem[];
} {
  try {
    const seenPromptIds = new Set<string>();
    const { ghostItems, queueItems } = collectGenerationBatchItems(seenPromptIds);
    const reproGhosts = collectReproductionJobGhosts(seenPromptIds, ghostItems.length);
    const externalGhosts = collectExternalQueueGhosts(
      seenPromptIds,
      ghostItems.length + reproGhosts.length
    );

    ghostItems.push(...reproGhosts, ...externalGhosts);
    queueItems.push(...reproGhosts, ...externalGhosts);

    const sortNewestFirst = (a: QueuedGhostCardItem, b: QueuedGhostCardItem) => {
      const ta = Date.parse(a.createdAt) || 0;
      const tb = Date.parse(b.createdAt) || 0;
      if (tb !== ta) return tb - ta;
      if (b.batchId !== a.batchId) return b.batchId - a.batchId;
      return b.itemIndex - a.itemIndex;
    };

    ghostItems.sort(sortNewestFirst);
    queueItems.sort(sortNewestFirst);

    return { ghostItems, queueItems };
  } catch {
    return { ghostItems: [], queueItems: [] };
  }
}

/**
 * Builds the sorted list of active/queued/indexing ghost preview cards (1 representative card per batch).
 */
export function getActiveGhostItems(): QueuedGhostCardItem[] {
  return getActiveGhostAndQueueItems().ghostItems;
}
