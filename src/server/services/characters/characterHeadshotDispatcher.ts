import { db } from '../../db.ts';
import { appConfig } from '../../config.ts';
import { logger } from '../../logger.ts';
import { copyImageMetadataToDerivedImage } from '../scannerService.ts';
import {
  COUCHY_COMFY_CLIENT_ID,
  invalidateComfyQueueCache,
  notifyImageIndexed,
  recordComfyExecutionError,
} from '../comfyuiLiveMonitor.ts';
import { pollComfyPromptCompletion } from '../comfyuiService.ts';
import {
  compileUpscaleWorkflow,
  compileWorkflowForGeneration,
  computeDimensionsFromMegapixels,
  findInlineUpscaleNodes,
  getWorkflowDefaults,
} from '../workflowCompilerService.ts';
import { normalizeResolutionSelectorRatio } from '../../../shared/types.ts';
import type { PendingLoraTaskRow } from './characterLoraLinker.ts';

/**
 * Tracks a dispatched headshot generation job, runs optional >3MP upscale, and sets the portrait.
 */
function trackHeadshotGenerationItem(
  taskId: number,
  characterId: number,
  itemId: number,
  promptId: string,
  fallbackUpscaleMp?: number,
  baseImageId?: number | null
): void {
  pollComfyPromptCompletion({
    promptId,
    characterId,
    onSuccess: async ({ firstImageId, firstOutputSpec }) => {
      if (fallbackUpscaleMp && fallbackUpscaleMp > 3.0 && firstOutputSpec) {
        try {
          const upscalePayload = compileUpscaleWorkflow({
            imageFilename: firstOutputSpec.filename,
            subfolder: firstOutputSpec.subfolder,
            targetMegapixels: fallbackUpscaleMp,
          });
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 8000);
          const upRes = await fetch(`${appConfig.comfyuiUrl}/prompt`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              prompt: upscalePayload,
              client_id: COUCHY_COMFY_CLIENT_ID,
            }),
          });
          clearTimeout(timer);

          if (upRes.ok) {
            const upData = (await upRes.json()) as { prompt_id?: string };
            if (upData.prompt_id) {
              db.prepare(
                `UPDATE generation_items
                 SET comfyui_prompt_id = ?, output_image_id = COALESCE(?, output_image_id)
                 WHERE id = ?`
              ).run(upData.prompt_id, firstImageId, itemId);
              invalidateComfyQueueCache();
              trackHeadshotGenerationItem(
                taskId,
                characterId,
                itemId,
                upData.prompt_id,
                undefined,
                firstImageId
              );
              return;
            }
          }
        } catch {
          // Fall back to base image below
        }
      }

      if (baseImageId && firstImageId && baseImageId !== firstImageId) {
        copyImageMetadataToDerivedImage(baseImageId, firstImageId);
      }

      const resolvedOutputImageId = firstImageId ?? baseImageId ?? null;
      db.prepare(
        `UPDATE generation_items
         SET status = 'completed', output_image_id = COALESCE(?, output_image_id), completed_at = datetime('now')
         WHERE id = ?`
      ).run(resolvedOutputImageId, itemId);

      if (resolvedOutputImageId) {
        const imgRow = db
          .prepare('SELECT content_hash FROM images WHERE id = ?')
          .get(resolvedOutputImageId) as { content_hash: string } | undefined;

        db.prepare(
          `UPDATE characters
           SET portrait_image_id = COALESCE(portrait_image_id, ?),
               portrait_content_hash = COALESCE(portrait_content_hash, ?),
               updated_at = datetime('now')
           WHERE id = ?`
        ).run(resolvedOutputImageId, imgRow?.content_hash || null, characterId);
      }

      db.prepare(
        `UPDATE pending_lora_character_tasks
         SET status = 'completed', error_message = NULL, updated_at = datetime('now')
         WHERE id = ?`
      ).run(taskId);

      notifyImageIndexed();
      logger.info(
        'CharAutomation',
        `Headshot completed for character #${characterId} -> image #${resolvedOutputImageId ?? 'none'}`
      );
    },
    onError: (errMsg) => {
      db.prepare(
        `UPDATE generation_items
         SET status = 'failed', error_message = ?, completed_at = datetime('now')
         WHERE id = ?`
      ).run(errMsg, itemId);
      db.prepare(
        `UPDATE pending_lora_character_tasks
         SET status = 'failed', error_message = ?, updated_at = datetime('now')
         WHERE id = ?`
      ).run(errMsg, taskId);
      recordComfyExecutionError({ promptId, message: errMsg });
      notifyImageIndexed();
    },
    onTimeout: () => {
      db.prepare(
        `UPDATE pending_lora_character_tasks
         SET status = 'failed', error_message = 'Timed out waiting for ComfyUI headshot completion.', updated_at = datetime('now')
         WHERE id = ?`
      ).run(taskId);
    },
  });
}

/**
 * Compiles and submits the default-workflow headshot prompt once the LoRA is ready in ComfyUI.
 */
export async function dispatchHeadshotGeneration(
  task: PendingLoraTaskRow,
  comfyLoraPath: string
): Promise<void> {
  const wfRow = (db
    .prepare('SELECT id FROM workflows WHERE is_default = 1 ORDER BY id ASC LIMIT 1')
    .get() ||
    db
      .prepare('SELECT id FROM workflows ORDER BY is_saved_library DESC, id ASC LIMIT 1')
      .get()) as { id: number } | undefined;

  if (!wfRow) {
    throw new Error('No default workflow configured for automatic headshot generation.');
  }
  if (!task.character_id) {
    throw new Error('Missing character ID for automatic headshot task.');
  }

  let wfDefaultMp: number | null = null;
  let wfDefaultAr: string | null = null;
  let wfDefaultCkpt: string | null = null;
  try {
    const wfDefaults = getWorkflowDefaults(wfRow.id);
    wfDefaultMp = wfDefaults.defaultMegapixels ?? null;
    wfDefaultAr = wfDefaults.defaultAspectRatio ?? null;
    wfDefaultCkpt = wfDefaults.defaultCheckpoint ?? null;
  } catch {
    // Use fallback defaults if workflow inspection fails
  }

  const resolvedAr = normalizeResolutionSelectorRatio(wfDefaultAr || undefined);
  const resolvedMp = Math.max(0.5, Math.min(10.0, wfDefaultMp ?? 3.0));
  const { width, height } = computeDimensionsFromMegapixels(resolvedAr, resolvedMp);

  const cleanTrigger = (task.trigger_word || '').trim();
  const promptLead = cleanTrigger || task.character_name.trim();
  const positivePrompt = promptLead
    ? `${promptLead} headshot smiling on neutral background.`
    : 'headshot smiling on neutral background.';
  const loraWeight =
    typeof task.recommended_weight === 'number' && Number.isFinite(task.recommended_weight)
      ? Math.max(-10, Math.min(10, task.recommended_weight))
      : 1.0;

  const batchInfo = db
    .prepare(
      `INSERT INTO generation_batches
        (character_id, workflow_id, theme_title, mode, total_count, aspect_ratio, megapixels, width, height, checkpoint_name, lora_count, lora_names_json)
       VALUES (?, ?, 'Auto Headshot', 'single', 1, ?, ?, ?, ?, ?, 1, ?)`
    )
    .run(
      task.character_id,
      wfRow.id,
      resolvedAr,
      resolvedMp,
      width,
      height,
      wfDefaultCkpt,
      JSON.stringify([comfyLoraPath])
    );
  const batchId = Number(batchInfo.lastInsertRowid);

  const seed = String(Math.floor(Math.random() * 1e15) + 1);
  const itemInfo = db
    .prepare(
      `INSERT INTO generation_items (batch_id, item_index, prompt, negative_prompt, seed, status)
       VALUES (?, 1, ?, '', ?, 'pending')`
    )
    .run(batchId, positivePrompt, seed);
  const itemId = Number(itemInfo.lastInsertRowid);

  // Trigger word is already placed in positivePrompt, so pass '' to avoid #30_27 duplicating it
  const apiPayload = compileWorkflowForGeneration({
    workflowId: wfRow.id,
    positivePrompt,
    triggerWord: '',
    negativePrompt: '',
    seed,
    aspectRatio: resolvedAr,
    megapixels: resolvedMp,
    width,
    height,
    loras: [
      {
        loraName: comfyLoraPath,
        modelStrength: loraWeight,
        clipStrength: loraWeight,
        triggerWord: cleanTrigger,
      },
    ],
    checkpointName: wfDefaultCkpt || undefined,
  });
  const hasInlineUpscale = Boolean(findInlineUpscaleNodes(apiPayload));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  const comfyRes = await fetch(`${appConfig.comfyuiUrl}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: controller.signal,
    body: JSON.stringify({
      prompt: apiPayload,
      client_id: COUCHY_COMFY_CLIENT_ID,
    }),
  });
  clearTimeout(timer);

  if (!comfyRes.ok) {
    const errText = await comfyRes.text();
    db.prepare(
      `UPDATE generation_items
       SET status = 'failed', error_message = ?, completed_at = datetime('now')
       WHERE id = ?`
    ).run(`ComfyUI HTTP ${comfyRes.status}: ${errText}`, itemId);
    throw new Error(`ComfyUI HTTP ${comfyRes.status}: ${errText}`);
  }

  const data = (await comfyRes.json()) as { prompt_id?: string };
  const promptId = data.prompt_id || `prompt-${Date.now()}-${itemId}`;

  db.prepare(
    `UPDATE generation_items SET comfyui_prompt_id = ?, status = 'submitted' WHERE id = ?`
  ).run(promptId, itemId);
  db.prepare(
    `UPDATE pending_lora_character_tasks
     SET status = 'submitted', generation_item_id = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(itemId, task.id);

  invalidateComfyQueueCache();
  trackHeadshotGenerationItem(
    task.id,
    task.character_id,
    itemId,
    promptId,
    resolvedMp > 3.0 && !hasInlineUpscale ? resolvedMp : undefined
  );

  logger.info(
    'CharAutomation',
    `Submitted auto-headshot for "${task.character_name}" (${promptId}) using LoRA "${comfyLoraPath}"`
  );
}
