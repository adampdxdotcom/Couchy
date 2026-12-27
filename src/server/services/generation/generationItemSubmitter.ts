import { appConfig } from '../../config.ts';
import { db } from '../../db.ts';
import { logger } from '../../logger.ts';
import {
  COUCHY_COMFY_CLIENT_ID,
  isBatchCancelled,
  markPromptsCancelled,
  markPromptSubmitted,
  notifyImageIndexed,
  recordComfyExecutionError,
} from '../comfyuiLiveMonitor.ts';
import { pollComfyPromptCompletion } from '../comfyuiService.ts';
import { normalizeBatchCharacterIds } from '../characterBatchUtils.ts';
import { copyImageMetadataToDerivedImage } from '../scannerService.ts';
import {
  attachGenerationItemOutputToSeries,
  preserveFailedGenerationConversation,
} from '../seriesService.ts';
import {
  compileUpscaleWorkflow,
  compileWorkflowForGeneration,
  findInlineUpscaleNodes,
} from '../workflowCompilerService.ts';
import type { GenerationLoraSelection } from '../../../shared/types.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';
import { applyGenerationBatchTagsForItem } from './generationBatchTagsService.ts';

/**
 * Tracks a submitted generation item via the unified ComfyUI poller, chaining
 * `upscale_workflow.json` only if a legacy workflow without inline upscale ran >3MP.
 */
function trackGenerationItem(
  itemId: number,
  promptId: string,
  characterIds: number[],
  fallbackUpscaleMp?: number,
  baseImageId?: number | null
): void {
  pollComfyPromptCompletion({
    promptId,
    characterId: characterIds[0] ?? null,
    characterIds,
    onSuccess: async ({ outputImageIds, firstImageId, firstOutputSpec }) => {
      if (outputImageIds.length > 0) {
        try {
          applyGenerationBatchTagsForItem(itemId, outputImageIds);
        } catch (tagErr) {
          logger.warn('ComfyUI', `Failed to apply batch tags for generation item #${itemId}`, tagErr);
        }
      }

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
              markPromptSubmitted(upData.prompt_id);
              trackGenerationItem(itemId, upData.prompt_id, characterIds, undefined, firstImageId);
              return;
            }
          }
        } catch (upErr) {
          console.warn('Automatic upscale pass failed, falling back to 3MP base image:', upErr);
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
        try {
          applyGenerationBatchTagsForItem(itemId, [resolvedOutputImageId]);
        } catch (tagErr) {
          logger.warn(
            'ComfyUI',
            `Failed to apply batch tags to image #${resolvedOutputImageId}`,
            tagErr
          );
        }
        try {
          attachGenerationItemOutputToSeries(itemId, resolvedOutputImageId);
        } catch (seriesErr) {
          logger.warn(
            'ComfyUI',
            `Failed to attach generated image #${resolvedOutputImageId} to series`,
            seriesErr
          );
        }
      }
      logger.info(
        'ComfyUI',
        `Completed generation item #${itemId} (${promptId}) -> image #${resolvedOutputImageId ?? 'none'}`
      );
    },
    onError: (errMsg) => {
      db.prepare(
        `UPDATE generation_items
         SET status = 'failed', error_message = ?, completed_at = datetime('now')
         WHERE id = ?`
      ).run(errMsg, itemId);
      const recovery = preserveFailedGenerationConversation(itemId);
      recordComfyExecutionError({
        promptId,
        message: errMsg,
        recovery,
      });
      notifyImageIndexed();
    },
    onTimeout: () => {
      db.prepare(
        `UPDATE generation_items
         SET status = 'failed',
             error_message = 'Job left ComfyUI queue or timed out before completing',
             completed_at = datetime('now')
         WHERE id = ? AND status IN ('pending', 'submitted')`
      ).run(itemId);
    },
  });
}

/**
 * Compiles a single generation item workflow, submits it to ComfyUI `/prompt`,
 * enforces cancellation races, and registers completion tracking.
 */
export async function submitItemToComfyUi(params: {
  batchId: number;
  itemId: number;
  prompt: string;
  seed: string;
  workflowId: number;
  aspectRatio: string;
  megapixels: number;
  steps?: number;
  width: number;
  height: number;
  loras: GenerationLoraSelection[];
  checkpointName: string | null;
  triggerWord?: string;
  negativePrompt?: string;
  characterId?: number | null;
  characterIds?: number[];
}): Promise<void> {
  const {
    batchId,
    itemId,
    prompt,
    seed,
    workflowId,
    aspectRatio,
    megapixels,
    steps,
    width,
    height,
    loras,
    checkpointName,
    triggerWord,
    negativePrompt,
    characterId,
    characterIds,
  } = params;
  const resolvedCharacterIds = normalizeBatchCharacterIds(characterIds, characterId);

  try {
    const apiPayload = compileWorkflowForGeneration({
      workflowId,
      positivePrompt: prompt,
      triggerWord: triggerWord !== undefined ? String(triggerWord) : undefined,
      negativePrompt: (negativePrompt || '').trim(),
      seed,
      aspectRatio,
      megapixels,
      steps,
      width,
      height,
      loras,
      checkpointName: checkpointName || undefined,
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
      throw new Error(`ComfyUI HTTP ${comfyRes.status}: ${errText}`);
    }

    const data = (await comfyRes.json()) as { prompt_id?: string };
    const promptId = data.prompt_id || `prompt-${Date.now()}-${itemId}`;

    // If the user cancelled this batch while /prompt was in flight, immediately remove it
    if (isBatchCancelled(batchId)) {
      markPromptsCancelled([promptId], batchId);
      fetch(`${appConfig.comfyuiUrl}/queue`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ delete: [promptId] }),
      }).catch(() => {});
      db.prepare(
        `UPDATE generation_items
         SET comfyui_prompt_id = ?, status = 'cancelled', error_message = 'Cancelled by user', completed_at = datetime('now')
         WHERE id = ?`
      ).run(promptId, itemId);
      return;
    }

    db.prepare(
      `UPDATE generation_items
       SET comfyui_prompt_id = ?, status = 'submitted'
       WHERE id = ?`
    ).run(promptId, itemId);
    markPromptSubmitted(promptId);

    trackGenerationItem(
      itemId,
      promptId,
      resolvedCharacterIds,
      megapixels > 3.0 && !hasInlineUpscale ? megapixels : undefined
    );
    logger.info(
      'ComfyUI',
      `Submitted batch #${batchId} item #${itemId} (${promptId}) [${width}x${height}]`
    );
  } catch (err: unknown) {
    const errMsg = getErrorMessage(err, 'Failed to submit to ComfyUI');
    logger.error('ComfyUI', `Failed to submit batch #${batchId} item #${itemId}`, errMsg);
    if (db.open) {
      db.prepare(
        `UPDATE generation_items
         SET status = 'failed', error_message = ?, completed_at = datetime('now')
         WHERE id = ?`
      ).run(errMsg, itemId);
      preserveFailedGenerationConversation(itemId);
    }
  }
}
