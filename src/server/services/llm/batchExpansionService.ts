import { db } from '../../db.ts';
import { logger } from '../../logger.ts';
import type {
  GenerationBatchRecord,
  GenerationLoraSelection,
  LlmCharacterContextInput,
  QuickGenChatMessage,
} from '../../../shared/types.ts';
import { isBatchCancelled } from '../comfyuiLiveMonitor.ts';
import {
  dispatchGenerationBatch,
  dispatchPendingGenerationItem,
  isPendingGenerationItemActive,
  touchBatchPendingItems,
  type PendingBatchSlot,
} from '../generationDispatchService.ts';
import { checkLmStudioStatus } from './llmClientService.ts';
import {
  buildOfflineFallbackShots,
  buildShotDirectorSystemPrompt,
  prepareBatchContext,
  type PreparedBatchContext,
} from './batchShotPromptBuilder.ts';
import {
  composeBatchShotPrompt,
  composeShotFromContext,
} from './batchShotComposer.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';

export { buildOfflineFallbackShots, composeBatchShotPrompt };

export interface GenerateSetPromptsParams {
  characters?: LlmCharacterContextInput[];
  characterName: string;
  characterDescription?: string;
  characterPhysicalDescription?: string;
  loraNames: string[];
  theme: string;
  count: number;
  basePromptTemplate: string;
  guidingTemplateId?: number;
  expansionDirective?: string;
  modelOverride?: string;
  baseUrlOverride?: string;
  chatMessages?: Array<{ role: string; content: string }>;
}

export interface ExecuteProgressiveAgentBatchParams {
  workflowId: number;
  characterId?: number | null;
  characterIds?: number[];
  characters?: LlmCharacterContextInput[];
  characterName: string;
  characterDescription?: string;
  characterPhysicalDescription?: string;
  loras: GenerationLoraSelection[];
  checkpointName?: string | null;
  triggerWord?: string;
  negativePrompt?: string;
  aspectRatio: string;
  megapixels?: number;
  steps?: number;
  theme: string;
  count: number;
  seriesId?: number | null;
  branchFromImageId?: number | null;
  inspirationFilename?: string | null;
  inspirationSourceUrl?: string | null;
  inspirationSourceImageId?: number | null;
  chatMessages?: Array<{ role: string; content: string }>;
  chatSnapshot?: QuickGenChatMessage[];
  tags?: string[];
}

/**
 * Expands a Set Concept / Photo Set Theme into N cohesive, full-detail standalone prompts
 * by authoring each shot sequentially with per-shot anchor & density verification.
 */
export async function generatePhotoSetPromptsWithAgent(params: GenerateSetPromptsParams): Promise<{
  prompts: string[];
  usedLmStudio: boolean;
  modelUsed: string;
  guidingTemplateName: string;
  sentSystemPrompt: string;
  sentUserPrompt: string;
  warning?: string;
}> {
  const ctx = prepareBatchContext(params);
  const baseUrl = (params.baseUrlOverride || ctx.settings.baseUrl).replace(/\/+$/, '');
  const status = await checkLmStudioStatus(params.baseUrlOverride ? baseUrl : undefined);

  const previewSystemPrompt = buildShotDirectorSystemPrompt({
    shotNumber: 1,
    totalShots: ctx.count,
    characterBlock: ctx.characterBlock,
    attachedLoraBlock: ctx.attachedLoraBlock,
    hasNonCharacterLoras: ctx.hasNonCharacterLoras,
    requireLoraCheck: ctx.hasNonCharacterLoras,
    lockedLoraCheck: null,
    cleanedDirective: ctx.cleanedDirective,
    wantsRearView: ctx.wantsRearView,
    isDualCharacter: ctx.isDualCharacter,
    hasDualTriggers: ctx.isDualCharacter && ctx.preserveTriggerTokens.length > 0,
  });

  if (!status.online) {
    return {
      prompts: ctx.fallbackShots,
      usedLmStudio: false,
      modelUsed: 'Built-in Photo Set Director (Local LLM Offline)',
      guidingTemplateName: 'Per-Shot Batch Director',
      sentSystemPrompt: previewSystemPrompt,
      sentUserPrompt: params.theme.trim(),
      warning: `Local LLM unreachable (${status.error || 'offline'}). Generated set variations using Couchy's built-in shot director so you can still preview or edit your set.`,
    };
  }

  const modelToUse =
    params.modelOverride || status.selectedModel || ctx.settings.selectedModel || 'local-model';
  const prompts: string[] = [];
  let lockedLoraCheck: string | null = null;
  let anyLlmSucceeded = false;

  for (let i = 0; i < ctx.count; i++) {
    const shotResult = await composeShotFromContext({
      ctx,
      shotNumber: i + 1,
      totalShots: ctx.count,
      theme: params.theme,
      characterName: params.characterName,
      previousPrompts: prompts,
      lockedLoraCheck,
      baseUrl,
      modelToUse,
      fallbackPrompt: ctx.fallbackShots[i],
    });
    if (shotResult.prompt !== ctx.fallbackShots[i]) {
      anyLlmSucceeded = true;
    }
    if (shotResult.loraCheck && !lockedLoraCheck) {
      lockedLoraCheck = shotResult.loraCheck;
    }
    prompts.push(shotResult.prompt);
  }

  return {
    prompts,
    usedLmStudio: anyLlmSucceeded,
    modelUsed: anyLlmSucceeded ? modelToUse : 'Built-in Photo Set Director (Local LLM Offline)',
    guidingTemplateName: 'Per-Shot Batch Director',
    sentSystemPrompt: previewSystemPrompt,
    sentUserPrompt: params.theme.trim(),
    ...(anyLlmSucceeded
      ? {}
      : {
          warning:
            'Local LLM did not return valid shot prompts; populated fallback shot variations.',
        }),
  };
}

async function runProgressiveAgentBatchShots(params: {
  batchId: number;
  pendingSlots: PendingBatchSlot[];
  totalCount: number;
  initialPrompt: string;
  initialLoraCheck: string | null;
  useLlm: boolean;
  baseUrl: string;
  modelToUse: string;
  batchParams: ExecuteProgressiveAgentBatchParams;
  ctx: PreparedBatchContext;
}): Promise<void> {
  const {
    batchId,
    pendingSlots,
    totalCount,
    initialPrompt,
    initialLoraCheck,
    useLlm,
    baseUrl,
    modelToUse,
    batchParams,
    ctx,
  } = params;

  // Yield so the Shot 1 HTTP response returns before background Shots 2..N begin
  await new Promise<void>((resolve) => setTimeout(resolve, 0));

  const previousPrompts = [initialPrompt];
  let lockedLoraCheck = initialLoraCheck;

  for (const slot of pendingSlots) {
    if (!db.open || isBatchCancelled(batchId)) {
      break;
    }
    if (!isPendingGenerationItemActive(slot.itemId)) {
      continue;
    }

    try {
      touchBatchPendingItems(batchId);

      let nextPrompt = ctx.fallbackShots[slot.itemIndex - 1] || ctx.fallbackShots[0];
      if (useLlm) {
        const composed = await composeShotFromContext({
          ctx,
          shotNumber: slot.itemIndex,
          totalShots: totalCount,
          theme: batchParams.theme,
          characterName: batchParams.characterName,
          previousPrompts,
          lockedLoraCheck,
          baseUrl,
          modelToUse,
          fallbackPrompt: nextPrompt,
        });
        nextPrompt = composed.prompt;
        if (composed.loraCheck && !lockedLoraCheck) {
          lockedLoraCheck = composed.loraCheck;
        }
      }

      if (!db.open || isBatchCancelled(batchId)) {
        break;
      }

      const { cancelled, skipped } = await dispatchPendingGenerationItem({
        batchId,
        itemId: slot.itemId,
        prompt: nextPrompt,
        seed: slot.seed,
        workflowId: batchParams.workflowId,
        aspectRatio: batchParams.aspectRatio,
        megapixels: batchParams.megapixels,
        steps: batchParams.steps,
        loras: batchParams.loras,
        checkpointName: batchParams.checkpointName,
        triggerWord: batchParams.triggerWord,
        negativePrompt: batchParams.negativePrompt ?? '',
        characterId: batchParams.characterId ?? null,
        characterIds: batchParams.characterIds,
      });

      if (cancelled) break;
      if (skipped) continue;
      previousPrompts.push(nextPrompt);
    } catch (err: unknown) {
      logger.error(
        'ComfyUI',
        `Progressive Agent Batch #${batchId} shot #${slot.itemIndex} failed`,
        getErrorMessage(err)
      );
      if (db.open) {
        db.prepare(
          `UPDATE generation_items
           SET status = 'failed', error_message = ?, completed_at = datetime('now')
           WHERE id = ? AND status = 'pending'`
        ).run(getErrorMessage(err, 'Failed during progressive batch shot generation'), slot.itemId);
      }
    }
  }
}

/**
 * Authors Shot 1 via Local LLM and dispatches immediately to ComfyUI (creating the Ghost card
 * and `multi_shot` series at once), then progressively authors and queues Shots 2..N in the background.
 */
export async function executeProgressiveAgentBatch(
  params: ExecuteProgressiveAgentBatchParams
): Promise<{
  batch: GenerationBatchRecord;
  batches: GenerationBatchRecord[];
  totalCount: number;
  usedLmStudio: boolean;
  progressiveTask?: Promise<void>;
}> {
  const totalCount = Math.max(1, Math.min(20, Number(params.count) || 1));
  const loraNames = (params.loras || []).map((l) => l.loraName);
  const ctx = prepareBatchContext({
    characters: params.characters,
    characterName: params.characterName,
    characterDescription: params.characterDescription,
    characterPhysicalDescription: params.characterPhysicalDescription,
    loraNames,
    theme: params.theme,
    count: totalCount,
    basePromptTemplate: '{theme}',
    chatMessages: params.chatMessages,
  });

  const baseUrl = ctx.settings.baseUrl.replace(/\/+$/, '');
  const status = await checkLmStudioStatus();
  const useLlm = Boolean(status.online);
  const modelToUse = status.selectedModel || ctx.settings.selectedModel || 'local-model';

  let shot1Prompt = ctx.fallbackShots[0];
  let lockedLoraCheck: string | null = null;
  let usedLmStudio = false;

  if (useLlm) {
    const shot1 = await composeShotFromContext({
      ctx,
      shotNumber: 1,
      totalShots: totalCount,
      theme: params.theme,
      characterName: params.characterName,
      previousPrompts: [],
      lockedLoraCheck: null,
      baseUrl,
      modelToUse,
      fallbackPrompt: ctx.fallbackShots[0],
    });
    shot1Prompt = shot1.prompt;
    lockedLoraCheck = shot1.loraCheck;
    usedLmStudio = shot1.prompt !== ctx.fallbackShots[0];
  }

  const { batch, batches, pendingSlots } = await dispatchGenerationBatch({
    characterId: params.characterId ?? null,
    characterIds: params.characterIds,
    workflowId: params.workflowId,
    mode: totalCount > 1 ? 'theme_set' : 'single',
    themeTitle: params.theme.trim().slice(0, 80),
    aspectRatio: params.aspectRatio,
    megapixels: params.megapixels,
    steps: params.steps,
    prompts: [shot1Prompt],
    totalPlannedCount: totalCount,
    triggerWord: params.triggerWord,
    negativePrompt: params.negativePrompt ?? '',
    loras: params.loras,
    checkpointName: params.checkpointName ?? undefined,
    seriesId: totalCount > 1 ? null : params.seriesId ?? null,
    branchFromImageId: totalCount > 1 ? null : params.branchFromImageId ?? null,
    inspirationFilename: params.inspirationFilename ?? null,
    inspirationSourceUrl: params.inspirationSourceUrl ?? null,
    inspirationSourceImageId: params.inspirationSourceImageId ?? null,
    chatSnapshot: params.chatSnapshot,
    tags: params.tags,
  });

  const progressiveTask =
    totalCount > 1 && pendingSlots && pendingSlots.length > 0
      ? runProgressiveAgentBatchShots({
          batchId: batch.id,
          pendingSlots,
          totalCount,
          initialPrompt: shot1Prompt,
          initialLoraCheck: lockedLoraCheck,
          useLlm,
          baseUrl,
          modelToUse,
          batchParams: params,
          ctx,
        })
      : undefined;

  return progressiveTask
    ? { batch, batches, totalCount, usedLmStudio, progressiveTask }
    : { batch, batches, totalCount, usedLmStudio };
}
