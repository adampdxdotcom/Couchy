import { logger } from '../../logger.ts';
import { postChatCompletion } from './llmClientService.ts';
import { extractLoraCheckBlock } from './llmPromptUtils.ts';
import {
  extractBatchConceptAnchors,
  extractPromptFromBatchShotResponse,
  verifyBatchShotQuality,
} from './batchPromptVerification.ts';
import {
  buildShotDirectorSystemPrompt,
  buildShotDirectorUserPrompt,
  type PreparedBatchContext,
} from './batchShotPromptBuilder.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';

export interface ComposeBatchShotParams {
  shotNumber: number;
  totalShots: number;
  theme: string;
  recentUserMessages: string[];
  resolvedBaseStyle: string;
  characterName: string;
  characterNames?: string[];
  preserveTriggerTokens?: string[];
  isDualCharacter?: boolean;
  characterBlock: string | null;
  attachedLoraBlock: string | null;
  nonCharacterLoraBlock: string | null;
  hasNonCharacterLoras: boolean;
  cleanedDirective: string;
  previousPrompts: string[];
  lockedLoraCheck: string | null;
  baseUrl: string;
  modelToUse: string;
  fallbackPrompt: string;
}

/**
 * Authors ONE standalone high-detail shot prompt (`shotNumber` of `totalShots`) via Local LLM,
 * verifying word density, user wardrobe/mood anchors, and attached LoRA cues with 1 targeted retry.
 */
export async function composeBatchShotPrompt(
  params: ComposeBatchShotParams
): Promise<{ prompt: string; loraCheck: string | null }> {
  const {
    shotNumber,
    totalShots,
    theme,
    recentUserMessages,
    resolvedBaseStyle,
    characterName,
    characterNames,
    preserveTriggerTokens,
    isDualCharacter = false,
    characterBlock,
    attachedLoraBlock,
    nonCharacterLoraBlock,
    hasNonCharacterLoras,
    cleanedDirective,
    previousPrompts,
    lockedLoraCheck,
    baseUrl,
    modelToUse,
    fallbackPrompt,
  } = params;

  const sanitizeNames =
    characterNames && characterNames.length > 0 ? characterNames : characterName;

  const requireLoraCheck = hasNonCharacterLoras && shotNumber === 1 && !lockedLoraCheck;
  const anchors = extractBatchConceptAnchors(theme, recentUserMessages);

  const systemPrompt = buildShotDirectorSystemPrompt({
    shotNumber,
    totalShots,
    characterBlock,
    attachedLoraBlock,
    hasNonCharacterLoras,
    requireLoraCheck,
    lockedLoraCheck,
    cleanedDirective,
    wantsRearView: anchors.wantsRearView,
    isDualCharacter,
    hasDualTriggers: isDualCharacter && Boolean(preserveTriggerTokens?.length),
  });

  const userPrompt = buildShotDirectorUserPrompt({
    shotNumber,
    totalShots,
    theme,
    recentUserMessages,
    resolvedBaseStyle,
    hasNonCharacterLoras,
    nonCharacterLoraBlock,
    previousPrompts,
    requireLoraCheck,
    matchedAnchorLabels: anchors.matchedRules.map((r) => r.label),
  });

  try {
    const res = await postChatCompletion({
      baseUrl,
      model: modelToUse,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      temperature: 0.74,
      maxTokens: 1150,
      timeoutMs: 45_000,
    });

    let latestRaw = res.content;
    let loraCheck = extractLoraCheckBlock(latestRaw) || lockedLoraCheck;
    let shotPrompt = extractPromptFromBatchShotResponse(
      latestRaw,
      sanitizeNames,
      preserveTriggerTokens
    );

    // Format recovery retry if no prompt was extracted
    if (shotPrompt.length < 15) {
      const formatRetry = await postChatCompletion({
        baseUrl,
        model: modelToUse,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
          { role: 'assistant', content: latestRaw },
          {
            role: 'user',
            content: `Format Error: Write ONE ~80–140 word standalone image prompt for Shot ${shotNumber} wrapped inside <proposed_prompt>...</proposed_prompt>.`,
          },
        ],
        temperature: 0.68,
        maxTokens: 1000,
        timeoutMs: 30_000,
      });
      const retryPrompt = extractPromptFromBatchShotResponse(
        formatRetry.content,
        sanitizeNames,
        preserveTriggerTokens
      );
      if (retryPrompt.length >= 15) {
        latestRaw = formatRetry.content;
        shotPrompt = retryPrompt;
        loraCheck = extractLoraCheckBlock(formatRetry.content) || loraCheck;
      }
    }

    if (shotPrompt.length >= 15) {
      const quality = verifyBatchShotQuality({
        shotPrompt,
        theme,
        recentUserMessages,
        loraCheck,
        nonCharacterLoraBlock,
        isDualCharacter,
      });

      if (!quality.passed) {
        logger.info(
          'LocalLLM',
          `Batch Shot ${shotNumber}/${totalShots} quality check failed (${quality.reasons.join(' | ')}) — retrying once`
        );
        const retryRes = await postChatCompletion({
          baseUrl,
          model: modelToUse,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
            { role: 'assistant', content: latestRaw },
            {
              role: 'user',
              content: [
                `Self-Check Failed for Shot ${shotNumber}:`,
                ...quality.reasons.map((r) => `- ${r}`),
                `Rewrite Shot ${shotNumber} inside <proposed_prompt>...</proposed_prompt> as a dense ~80–140 word 5-part paragraph that fixes every item above.`,
              ].join('\n'),
            },
          ],
          temperature: 0.66,
          maxTokens: 1150,
          timeoutMs: 35_000,
        });

        const improved = extractPromptFromBatchShotResponse(
          retryRes.content,
          sanitizeNames,
          preserveTriggerTokens
        );
        if (improved.length >= 15) {
          const improvedQuality = verifyBatchShotQuality({
            shotPrompt: improved,
            theme,
            recentUserMessages,
            loraCheck,
            nonCharacterLoraBlock,
            isDualCharacter,
          });
          if (improvedQuality.passed || improvedQuality.wordCount > quality.wordCount) {
            shotPrompt = improved;
            loraCheck = extractLoraCheckBlock(retryRes.content) || loraCheck;
          }
        }
      }

      return { prompt: shotPrompt, loraCheck };
    }
  } catch (err: unknown) {
    logger.warn(
      'LocalLLM',
      `Batch Shot ${shotNumber}/${totalShots} LLM call failed, using fallback`,
      getErrorMessage(err)
    );
  }

  return { prompt: fallbackPrompt, loraCheck: lockedLoraCheck };
}

/** Convenience wrapper that unpacks a PreparedBatchContext into composeBatchShotPrompt. */
export function composeShotFromContext(params: {
  ctx: PreparedBatchContext;
  shotNumber: number;
  totalShots: number;
  theme: string;
  characterName: string;
  previousPrompts: string[];
  lockedLoraCheck: string | null;
  baseUrl: string;
  modelToUse: string;
  fallbackPrompt: string;
}): Promise<{ prompt: string; loraCheck: string | null }> {
  const { ctx, ...rest } = params;
  return composeBatchShotPrompt({
    ...rest,
    recentUserMessages: ctx.recentUserMessages,
    resolvedBaseStyle: ctx.resolvedBaseStyle,
    characterNames: ctx.resolvedCharacterNames,
    preserveTriggerTokens: ctx.preserveTriggerTokens,
    isDualCharacter: ctx.isDualCharacter,
    characterBlock: ctx.characterBlock,
    attachedLoraBlock: ctx.attachedLoraBlock,
    nonCharacterLoraBlock: ctx.nonCharacterLoraBlock,
    hasNonCharacterLoras: ctx.hasNonCharacterLoras,
    cleanedDirective: ctx.cleanedDirective,
  });
}
