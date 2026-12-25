import { logger } from '../../logger.ts';
import type { LlmCharacterContextInput } from '../../../shared/types.ts';
import {
  checkLmStudioStatus,
  getLmStudioSettings,
  postChatCompletion,
} from './llmClientService.ts';
import {
  buildLlmCharacterAndLoraContext,
  normalizeLoraMatchKey,
  verifyPromptReflectsLoraCheck,
} from './llmPromptUtils.ts';
import {
  getCandidateHandle,
  loadAgentCatalog,
  parseAgentConversationResponse,
} from './llmAgentCatalogAndParser.ts';
import { getErrorMessage, getErrorStatus } from '../../../shared/errorUtils.ts';
export { parseShotPromptsFromLlm } from './batchPromptVerification.ts';
export { generatePhotoSetPromptsWithAgent } from './batchExpansionService.ts';

/**
 * Interactive multi-turn Quick Gen Conversation handler via Local LLM `/v1/chat/completions`.
 * Extracts `<proposed_prompt>` / `<proposed_concept>`, `<selected_loras>`, and `<selected_preset>`.
 */
export async function converseQuickGenPrompt(params: {
  messages: Array<{
    role: 'user' | 'assistant';
    content: string;
    proposedPrompt?: string | null;
    proposalKind?: 'prompt' | 'concept';
  }>;
  characters?: LlmCharacterContextInput[];
  characterName?: string;
  characterDescription?: string;
  characterPhysicalDescription?: string;
  loraNames?: string[];
  excludedLoras?: string[];
  activePresetName?: string;
  batchCount?: number;
}): Promise<{
  reply: string;
  proposedPrompt: string | null;
  proposalKind: 'prompt' | 'concept';
  selectedLoras: string[];
  selectedPreset: { id: number; name: string; nickname: string } | null;
  modelUsed: string;
}> {
  const status = await checkLmStudioStatus();
  if (!status.online) {
    throw new Error('Local LLM is offline. Start your Local LLM server to use Conversation mode.');
  }
  const targetBatchCount = Math.max(1, Math.min(20, Number(params.batchCount) || 1));

  const settings = getLmStudioSettings();
  const baseUrl = settings.baseUrl.replace(/\/+$/, '');
  const modelToUse = status.selectedModel || settings.selectedModel || 'local-model';

  const excludedKeys = new Set(
    (params.excludedLoras || []).map((l) => normalizeLoraMatchKey(l)).filter(Boolean)
  );
  const attachedKeys = new Set(
    (params.loraNames || []).map((l) => normalizeLoraMatchKey(l)).filter(Boolean)
  );

  const { candidateRows, presetRows, presetItemsMap } = loadAgentCatalog();
  const availableCandidates = candidateRows.filter((c) => {
    const fileKey = normalizeLoraMatchKey(c.filename);
    const nameKey = normalizeLoraMatchKey(c.name);
    const nickKey = c.nickname ? normalizeLoraMatchKey(c.nickname) : '';
    const isExcluded =
      excludedKeys.has(fileKey) ||
      excludedKeys.has(nameKey) ||
      Boolean(nickKey && excludedKeys.has(nickKey));
    const isAlreadyAttached =
      attachedKeys.has(fileKey) ||
      attachedKeys.has(nameKey) ||
      Boolean(nickKey && attachedKeys.has(nickKey));
    return !isExcluded && !isAlreadyAttached;
  });

  const {
    characterBlock,
    attachedLoraBlock,
    isDualCharacter,
    resolvedCharacterNames,
    preserveTriggerTokens,
  } = buildLlmCharacterAndLoraContext({
    characters: params.characters,
    characterName: params.characterName,
    characterDescription: params.characterDescription,
    characterPhysicalDescription: params.characterPhysicalDescription,
    loraNames: params.loraNames,
  });

  const contextNotes: string[] = [];
  if (characterBlock) contextNotes.push(characterBlock);
  if (params.activePresetName?.trim()) {
    contextNotes.push(`Active LoRA Preset: ${params.activePresetName.trim()}`);
  }
  if (attachedLoraBlock) contextNotes.push(attachedLoraBlock);

  if (presetRows.length > 0) {
    const presetLines = presetRows.map((p) => {
      const handle = getCandidateHandle(p);
      const baseLabel = p.checkpoint_name
        ? `Base: ${p.checkpoint_name.replace(/\.(safetensors|pt|ckpt|gguf|sft)$/i, '')}`
        : 'Base: System Workflow Default';
      const lorasSummary = (presetItemsMap.get(p.id) || []).join(', ');
      const composition = lorasSummary ? `${baseLabel}; LoRAs: ${lorasSummary}` : baseLabel;
      return `- @${handle} [${composition}]: ${p.agent_description.trim()}`;
    });
    contextNotes.push(
      [
        `Saved LoRA Presets available for selection (each applies a curated Base Model + LoRA stack with tuned strengths):`,
        ...presetLines,
        `Preset Selection Rules:`,
        `- If one of these saved Presets best fits the user's request, emit <selected_preset>"@handle"</selected_preset> (choose at most 1 preset).`,
        `- Do NOT write preset handles or LoRA filenames inside the generated prompt itself.`,
      ].join('\n')
    );
  }

  if (availableCandidates.length > 0) {
    const catalogLines = availableCandidates.map((c) => {
      const handle = getCandidateHandle(c);
      const cat =
        c.lora_category && c.lora_category !== 'unclassified' ? ` [${c.lora_category}]` : '';
      return `- @${handle}${cat}: ${c.llm_description.trim()}`;
    });
    contextNotes.push(
      [
        `Optional non-character LoRAs available for selection (not yet attached):`,
        ...catalogLines,
        `LoRA Selection Rules:`,
        `- Already-attached LoRAs remain active automatically—only select NEW additional LoRAs from the list above if they clearly match the scene, style, lighting, or outfit (up to 3 handles inside <selected_loras>["@handle1", "@handle2"]</selected_loras>).`,
        `- Do NOT select character LoRAs or write trigger words inside the prompt.`,
      ].join('\n')
    );
  }

  if (excludedKeys.size > 0) {
    const excludedLabels = candidateRows
      .filter((c) => {
        const fileKey = normalizeLoraMatchKey(c.filename);
        const nickKey = c.nickname ? normalizeLoraMatchKey(c.nickname) : '';
        return excludedKeys.has(fileKey) || (nickKey && excludedKeys.has(nickKey));
      })
      .map((c) => `@${getCandidateHandle(c)}`);
    const fallbackExcluded = Array.from(excludedKeys).map((k) => `@${k}`);
    const displayExcluded = excludedLabels.length > 0 ? excludedLabels : fallbackExcluded;
    contextNotes.push(
      `User-deselected LoRAs (respect the user's choice and do NOT select these again unless the user explicitly asks to re-enable them): ${displayExcluded.join(', ')}.`
    );
  }

  if (targetBatchCount > 1) {
    contextNotes.push(
      `ACTIVE MODE: BATCH SET CONCEPT (x${targetBatchCount} shots). Wrap the approved Set Concept in <proposed_concept>...</proposed_concept> tags (do not emit <proposed_prompt>). Specify the Visual Medium & Color Palette, Subject Styling/Wardrobe (preserving exact user-requested garments, partial nudity/undress, and facial expression/emotion verbatim without sanitizing), Environment & Lighting plan (preserving requested genre/mood; fixed for one continuous scene, or progression/multi-location if requested), and the ${targetBatchCount}-shot arc.`
    );
  } else {
    contextNotes.push(
      `ACTIVE MODE: SINGLE SHOT. Wrap each ready-to-generate prompt in <proposed_prompt>...</proposed_prompt> tags.`
    );
  }

  if (isDualCharacter) {
    contextNotes.push(
      targetBatchCount > 1
        ? `ACTIVE SUBJECT MODE: TWO CHARACTERS (DUO). Design the <proposed_concept> explicitly around BOTH Subject 1 and Subject 2 appearing together across all ${targetBatchCount} shots—specifying distinct wardrobe/styling, contrasting visual cues, and how the two subjects interact so neither character is dropped.`
        : `ACTIVE SUBJECT MODE: TWO CHARACTERS (DUO). Every <proposed_prompt> MUST clearly frame BOTH Subject 1 and Subject 2 together with distinct spatial positions (e.g., left/right or foreground/midground), distinct poses, expressions, wardrobe, and natural interaction between them. If Trigger Tokens are listed in DUAL-CHARACTER MODE, bind each subject's exact Trigger Token directly beside their description so each LoRA maps to the right person.`
    );
  }

  contextNotes.push(
    [
      `LORA CONCEPT SELF-CHECK & TAG ORDER (whenever you emit a <proposed_prompt> or <proposed_concept> and any non-character LoRA is already attached OR newly selected via <selected_loras>):`,
      `1. Write your brief conversational reply first.`,
      `2. If selecting new LoRA(s) or a preset on this turn, emit <selected_preset> / <selected_loras> BEFORE the prompt block.`,
      `3. Next, emit <lora_check>...</lora_check> listing each active or newly selected non-character LoRA and the concrete visual elements (setting, architecture, uniform/wardrobe, props, lighting, or style) that MUST appear in your proposal (if the user explicitly asked to change away from an earlier LoRA's setting/outfit, mark that line "Skip: user pivot").`,
      `4. Finally, emit <proposed_prompt>...</proposed_prompt> (or <proposed_concept>...</proposed_concept>) explicitly weaving every active visual element from <lora_check> into the scene description.`,
    ].join('\n')
  );

  const validMessages = params.messages.filter(
    (m) =>
      m &&
      (m.role === 'user' || m.role === 'assistant') &&
      Boolean(m.content?.trim() || m.proposedPrompt?.trim())
  );

  // Re-attach proposed blocks inside recent turns since UI storage separates them from `content`
  const recentRaw = validMessages.slice(-10);
  const recentMessages = recentRaw.map((m) => {
    const baseContent = (m.content || '').trim();
    const promptBlock = m.proposedPrompt?.trim();
    const tag = m.proposalKind === 'concept' ? 'proposed_concept' : 'proposed_prompt';
    if (
      m.role === 'assistant' &&
      promptBlock &&
      !/<(?:proposed_prompt|proposed_concept)>/i.test(baseContent)
    ) {
      const combined = baseContent
        ? `${baseContent}\n\n<${tag}>\n${promptBlock}\n</${tag}>`
        : `<${tag}>\n${promptBlock}\n</${tag}>`;
      return { role: m.role, content: combined };
    }
    return { role: m.role, content: baseContent };
  });

  // Pin latest proposed block if it scrolled outside the 10-message sliding window
  const latestPromptInAll = [...validMessages]
    .reverse()
    .find((m) => m.role === 'assistant' && m.proposedPrompt?.trim())
    ?.proposedPrompt?.trim();
  const latestPromptInRecent = recentRaw.some(
    (m) =>
      m.role === 'assistant' &&
      (Boolean(m.proposedPrompt?.trim()) ||
        /<(?:proposed_prompt|proposed_concept)>/i.test(m.content || ''))
  );
  if (latestPromptInAll && !latestPromptInRecent) {
    contextNotes.push(
      `Latest active <proposed_prompt> from earlier in this series (preserve its unchanged wardrobe and environment anchors verbatim unless asked to change them):\n<proposed_prompt>\n${latestPromptInAll}\n</proposed_prompt>`
    );
  }

  const systemPrompt = `${settings.conversationSystemPrompt}\n\n${contextNotes.join('\n\n')}`.trim();

  try {
    const res = await postChatCompletion({
      baseUrl,
      model: modelToUse,
      messages: [{ role: 'system', content: systemPrompt }, ...recentMessages],
      temperature: 0.7,
      maxTokens: 1650,
      timeoutMs: 90_000,
    });

    const sanitizeNames =
      resolvedCharacterNames.length > 0
        ? resolvedCharacterNames
        : params.characterName
          ? [params.characterName]
          : undefined;

    const parsed = parseAgentConversationResponse({
      withoutThink: res.content,
      availableCandidates,
      presetRows,
      targetBatchCount,
      characterNames: sanitizeNames,
      preserveTokens: preserveTriggerTokens,
    });

    // Combine already-attached LoRAs + any newly selected LoRAs from this turn for post-generation verification
    const combinedLoraNames = Array.from(
      new Set([...(params.loraNames || []), ...parsed.selectedLoras])
    );
    const { nonCharacterLoraBlock, hasNonCharacterLoras } = buildLlmCharacterAndLoraContext({
      characters: params.characters,
      characterName: params.characterName,
      loraNames: combinedLoraNames,
    });

    if (parsed.proposedPrompt && hasNonCharacterLoras) {
      const checkResult = verifyPromptReflectsLoraCheck(
        parsed.proposedPrompt,
        parsed.loraCheck,
        nonCharacterLoraBlock
      );

      if (parsed.loraCheck) {
        logger.info(
          'LocalLLM',
          `Conversation <lora_check> (${checkResult.passed ? 'verified' : 'missed concept — retrying'}): ${parsed.loraCheck.replace(/\s+/g, ' ')}`
        );
      }

      if (!checkResult.passed) {
        const missingPreview = checkResult.expectedKeywords.slice(0, 10).join(', ');
        const targetTag = parsed.proposalKind === 'concept' ? 'proposed_concept' : 'proposed_prompt';
        const retryRes = await postChatCompletion({
          baseUrl,
          model: modelToUse,
          messages: [
            { role: 'system', content: systemPrompt },
            ...recentMessages,
            { role: 'assistant', content: res.content },
            {
              role: 'user',
              content: `Self-Check Verification Failed: Your <${targetTag}> did not explicitly include the visual concepts from your active/selected LoRAs (expected visual cues such as: ${missingPreview}). Keep your conversational reply, <selected_loras>, and <lora_check>, and rewrite <${targetTag}>...</${targetTag}> so the setting, wardrobe, lighting, or visual style explicitly depicts those LoRA elements.`,
            },
          ],
          temperature: 0.65,
          maxTokens: 1500,
          timeoutMs: 60_000,
        });

        const retryParsed = parseAgentConversationResponse({
          withoutThink: retryRes.content,
          availableCandidates,
          presetRows,
          targetBatchCount,
          characterNames: sanitizeNames,
          preserveTokens: preserveTriggerTokens,
        });

        if (retryParsed.proposedPrompt && retryParsed.proposedPrompt.length >= 15) {
          parsed.proposedPrompt = retryParsed.proposedPrompt;
          if (retryParsed.reply) parsed.reply = retryParsed.reply;
          if (retryParsed.selectedLoras.length > 0) {
            parsed.selectedLoras = Array.from(
              new Set([...parsed.selectedLoras, ...retryParsed.selectedLoras])
            ).slice(0, 3);
          }
          if (!parsed.selectedPreset && retryParsed.selectedPreset) {
            parsed.selectedPreset = retryParsed.selectedPreset;
          }
          logger.info(
            'LocalLLM',
            'Conversation post-generation LoRA verification retry succeeded'
          );
        }
      }
    }

    logger.info(
      'LocalLLM',
      `Conversation turn completed (${res.modelUsed}) | proposalKind=${parsed.proposalKind} | duo=${isDualCharacter} | hasProposal=${Boolean(
        parsed.proposedPrompt
      )} | selectedLoras=${parsed.selectedLoras.length > 0 ? parsed.selectedLoras.join(', ') : 'none'} | selectedPreset=${parsed.selectedPreset ? parsed.selectedPreset.name : 'none'}`
    );

    return {
      reply: parsed.reply,
      proposedPrompt: parsed.proposedPrompt,
      proposalKind: parsed.proposalKind,
      selectedLoras: parsed.selectedLoras,
      selectedPreset: parsed.selectedPreset,
      modelUsed: res.modelUsed,
    };
  } catch (err: unknown) {
    const httpStatus = getErrorStatus(err);
    if (httpStatus) {
      const errBody =
        typeof err === 'object' && err !== null && 'errBody' in err && typeof err.errBody === 'string'
          ? err.errBody
          : undefined;
      logger.error('LocalLLM', `Conversation HTTP ${httpStatus}`, errBody || getErrorMessage(err));
    }
    throw err;
  }
}
