import { db } from '../db.ts';
import { logger } from '../logger.ts';
import {
  type GenerationBatchRecord,
  type GenerationLoraSelection,
  type LlmCharacterContextInput,
} from '../../shared/types.ts';
import { normalizeBatchCharacterIds } from './characterBatchUtils.ts';
import { isBatchCancelled } from './comfyuiLiveMonitor.ts';
import {
  dispatchGenerationBatch,
  dispatchPendingGenerationItem,
  isPendingGenerationItemActive,
  touchBatchPendingItems,
  type PendingBatchSlot,
} from './generationDispatchService.ts';
import { normalizeLoraMatchKey } from './llm/llmPromptUtils.ts';
import {
  composeRandomRollPrompt,
  extractLoraCheckFromRandomRollResponse,
  extractPromptFromRandomRollResponse,
  resolveSelectedBaseCandidate,
  verifyPromptReflectsLoraCheck,
  type BaseModelCandidate,
} from './randomRollPromptService.ts';
import {
  computeSublinearPopularityWeight,
  getRecentCheckpointKeys,
  isIdentityOrDemographicTag,
  normalizeBaseModelGroup,
  pickWeightedItem,
  recordRecentRoll,
  type WeightedCandidate,
} from './randomRollWeighting.ts';
import {
  getEligibleDescribedCheckpoints,
  pickWeightedCheckpointFallback,
  selectRolledAspectRatio,
  selectRolledCharacter,
  selectRolledStyleLoras,
  selectRolledTags,
} from './randomRollSelectors.ts';
import { getWorkflowDefaults } from './workflowCompilerService.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';

export {
  computeSublinearPopularityWeight,
  extractLoraCheckFromRandomRollResponse,
  extractPromptFromRandomRollResponse,
  getEligibleDescribedCheckpoints,
  isIdentityOrDemographicTag,
  normalizeBaseModelGroup,
  pickWeightedItem,
  resolveSelectedBaseCandidate,
  selectRolledCharacter,
  selectRolledStyleLoras,
  selectRolledTags,
  verifyPromptReflectsLoraCheck,
  type BaseModelCandidate,
  type WeightedCandidate,
};

export interface RandomRollSummary {
  characterId: number;
  characterIds: number[];
  characterName: string;
  checkpointName: string | null;
  loraNames: string[];
  tags: string[];
  aspectRatio: string;
  usedLmStudio: boolean;
  prompt: string;
  totalCount: number;
}

/**
 * Sequentially authors Shots 2..N via the Local LLM agent (sharing prior shot prompts
 * to avoid repetition) and dispatches each shot to ComfyUI as soon as its prompt is ready.
 */
async function runProgressiveRandomRollShots(params: {
  batchId: number;
  workflowId: number;
  pendingSlots: PendingBatchSlot[];
  totalCount: number;
  initialPrompt: string;
  characterId: number;
  characterIds: number[];
  characters: LlmCharacterContextInput[];
  characterName: string;
  characterDescription: string;
  characterPhysicalDescription: string;
  loras: GenerationLoraSelection[];
  hasStyleLoras: boolean;
  tags: string[];
  aspectRatio: string;
  triggerWord: string;
  baseCandidates: BaseModelCandidate[];
  lockedCheckpoint: string | null;
  lockedLoraCheck?: string | null;
}): Promise<void> {
  const previousPrompts = [params.initialPrompt];

  for (const slot of params.pendingSlots) {
    if (!db.open || isBatchCancelled(params.batchId)) {
      break;
    }
    if (!isPendingGenerationItemActive(slot.itemId)) {
      continue;
    }

    try {
      touchBatchPendingItems(params.batchId);

      const { prompt } = await composeRandomRollPrompt({
        characters: params.characters,
        characterName: params.characterName,
        characterDescription: params.characterDescription,
        characterPhysicalDescription: params.characterPhysicalDescription,
        loraNames: params.loras.map((l) => l.loraName),
        hasStyleLoras: params.hasStyleLoras,
        tags: params.tags,
        baseCandidates: params.baseCandidates,
        fallbackCheckpoint: params.lockedCheckpoint,
        recentCheckpointKeys: getRecentCheckpointKeys(),
        shotNumber: slot.itemIndex,
        totalShots: params.totalCount,
        previousPrompts,
        lockedCheckpoint: params.lockedCheckpoint,
        lockedLoraCheck: params.lockedLoraCheck,
      });

      if (!db.open || isBatchCancelled(params.batchId)) {
        break;
      }

      const { cancelled, skipped } = await dispatchPendingGenerationItem({
        batchId: params.batchId,
        itemId: slot.itemId,
        prompt,
        seed: slot.seed,
        workflowId: params.workflowId,
        aspectRatio: params.aspectRatio,
        triggerWord: params.triggerWord,
        negativePrompt: '',
        loras: params.loras,
        checkpointName: params.lockedCheckpoint,
        characterId: params.characterId,
        characterIds: params.characterIds,
      });

      if (cancelled) break;
      if (skipped) continue;
      previousPrompts.push(prompt);
    } catch (err: unknown) {
      logger.error(
        'ComfyUI',
        `Progressive Random Roll batch #${params.batchId} shot #${slot.itemIndex} failed`,
        getErrorMessage(err)
      );
      if (db.open) {
        db.prepare(
          `UPDATE generation_items
           SET status = 'failed', error_message = ?, completed_at = datetime('now')
           WHERE id = ? AND status = 'pending'`
        ).run(getErrorMessage(err, 'Failed during progressive Random Roll generation'), slot.itemId);
      }
    }
  }
}

/**
 * Picks a popularity-weighted character (or uses up to 2 pinned characterIds when provided),
 * compatible style LoRAs, tags, and aspect ratio, then authors Shot 1 and dispatches immediately.
 * Unpinned rolls always select 1 character; pinned 2-character rolls automatically engage Duo Mode.
 */
export async function executeRandomRoll(options?: {
  characterId?: number | null;
  characterIds?: number[];
  count?: number | null;
}): Promise<{
  batch: GenerationBatchRecord;
  batches: GenerationBatchRecord[];
  rollSummary: RandomRollSummary;
  progressiveTask?: Promise<void>;
}> {
  const defaultWf = db
    .prepare(
      'SELECT id FROM workflows ORDER BY is_default DESC, is_saved_library DESC, id ASC LIMIT 1'
    )
    .get() as { id: number } | undefined;
  if (!defaultWf) {
    throw new Error('No default ComfyUI workflow configured.');
  }

  const totalCount = Math.max(
    1,
    Math.min(8, Math.round(Number(options?.count ?? 1)) || 1)
  );
  const wfDefaults = getWorkflowDefaults(defaultWf.id);
  const pinnedIds = normalizeBatchCharacterIds(options?.characterIds, options?.characterId);
  const rolledEntries =
    pinnedIds.length > 0
      ? pinnedIds.map((cid) => selectRolledCharacter(cid))
      : [selectRolledCharacter()];

  const primaryCharacter = rolledEntries[0].character;
  const rolledCharacterIds = rolledEntries.map((e) => e.character.id);
  const combinedCharacterName = rolledEntries.map((e) => e.character.name).join(' · ');

  const charBaseGroup =
    rolledEntries.map((e) => normalizeBaseModelGroup(e.charLora?.base_model)).find(Boolean) || '';
  const styleLoras = selectRolledStyleLoras(charBaseGroup);
  const effectiveBaseGroup =
    charBaseGroup ||
    styleLoras.map((sl) => normalizeBaseModelGroup(sl.baseModel)).find(Boolean) ||
    '';

  const tags = selectRolledTags(5);
  const aspectRatio = selectRolledAspectRatio(wfDefaults.defaultAspectRatio ?? null);
  const baseCandidates = getEligibleDescribedCheckpoints(effectiveBaseGroup);
  const fallbackCheckpoint = pickWeightedCheckpointFallback(
    baseCandidates,
    wfDefaults.defaultCheckpoint ?? null
  );

  // Stack pinned character LoRAs first (deduped), then compatible style LoRAs up to the 5-LoRA cap
  const loras: GenerationLoraSelection[] = [];
  const seenLoraKeys = new Set<string>();
  for (const entry of rolledEntries) {
    if (!entry.charLora) continue;
    const key = normalizeLoraMatchKey(entry.charLora.lora_name);
    if (!key || seenLoraKeys.has(key) || loras.length >= 5) continue;
    seenLoraKeys.add(key);
    loras.push({
      loraName: entry.charLora.lora_name,
      modelStrength: Number(entry.charLora.default_model_strength ?? 1.0),
      clipStrength: Number(entry.charLora.default_clip_strength ?? 1.0),
      triggerWord: entry.charLora.trigger_word || '',
    });
  }
  for (const sl of styleLoras) {
    const key = normalizeLoraMatchKey(sl.filename);
    if (!key || seenLoraKeys.has(key) || loras.length >= 5) continue;
    seenLoraKeys.add(key);
    loras.push({
      loraName: sl.filename,
      modelStrength: sl.modelStrength,
      clipStrength: sl.clipStrength,
      triggerWord: sl.triggerWord,
    });
  }

  const triggerWord = Array.from(
    new Set(
      [
        ...rolledEntries.map((e) => e.charLora?.trigger_word),
        ...styleLoras.map((sl) => sl.triggerWord),
      ]
        .flatMap((t) => (t || '').split(','))
        .map((t) => t.trim())
        .filter(Boolean)
    )
  ).join(', ');

  const llmCharacters: LlmCharacterContextInput[] = rolledEntries.map((e) => ({
    name: e.character.name,
    description: e.character.description || undefined,
    physicalDescription: e.character.physical_description || undefined,
    triggerWord: e.charLora?.trigger_word || undefined,
  }));

  const { prompt, checkpointName, usedLmStudio, loraCheck } = await composeRandomRollPrompt({
    characters: llmCharacters,
    characterName: primaryCharacter.name,
    characterDescription: primaryCharacter.description || '',
    characterPhysicalDescription: primaryCharacter.physical_description || '',
    loraNames: loras.map((l) => l.loraName),
    hasStyleLoras: styleLoras.length > 0,
    tags,
    baseCandidates,
    fallbackCheckpoint,
    recentCheckpointKeys: getRecentCheckpointKeys(),
    shotNumber: 1,
    totalShots: totalCount,
  });

  recordRecentRoll(
    rolledCharacterIds,
    styleLoras.map((l) => l.filename),
    checkpointName
  );

  // Omit megapixels and steps so dispatch uses the default workflow's native resolution & steps
  const { batch, batches, pendingSlots } = await dispatchGenerationBatch({
    characterId: primaryCharacter.id,
    characterIds: rolledCharacterIds,
    workflowId: defaultWf.id,
    mode: totalCount > 1 ? 'theme_set' : 'single',
    themeTitle: totalCount > 1 ? 'Random Roll Set' : 'Random Roll',
    aspectRatio,
    prompts: [prompt],
    totalPlannedCount: totalCount,
    triggerWord,
    negativePrompt: '',
    loras,
    checkpointName,
  });

  const progressiveTask =
    totalCount > 1 && pendingSlots && pendingSlots.length > 0
      ? runProgressiveRandomRollShots({
          batchId: batch.id,
          workflowId: defaultWf.id,
          pendingSlots,
          totalCount,
          initialPrompt: prompt,
          characterId: primaryCharacter.id,
          characterIds: rolledCharacterIds,
          characters: llmCharacters,
          characterName: primaryCharacter.name,
          characterDescription: primaryCharacter.description || '',
          characterPhysicalDescription: primaryCharacter.physical_description || '',
          loras,
          hasStyleLoras: styleLoras.length > 0,
          tags,
          aspectRatio,
          triggerWord,
          baseCandidates,
          lockedCheckpoint: checkpointName,
          lockedLoraCheck: loraCheck,
        })
      : undefined;

  const rollSummary: RandomRollSummary = {
    characterId: primaryCharacter.id,
    characterIds: rolledCharacterIds,
    characterName: combinedCharacterName,
    checkpointName,
    loraNames: loras.map((l) => l.loraName),
    tags,
    aspectRatio,
    usedLmStudio,
    prompt,
    totalCount,
  };

  logger.info(
    'ComfyUI',
    `Random Roll queued batch #${batch.id} (${totalCount} shot${totalCount === 1 ? '' : 's'}): char=${combinedCharacterName} ckpt=${checkpointName || 'default'} loras=${loras.length} ar=${aspectRatio} llm=${usedLmStudio}`
  );

  return progressiveTask
    ? { batch, batches, rollSummary, progressiveTask }
    : { batch, batches, rollSummary };
}
