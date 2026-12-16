import type { LlmCharacterContextInput } from '../../../shared/types.ts';
import {
  DEFAULT_BATCH_EXPANSION_PROMPT,
  getLmStudioSettings,
} from './llmClientService.ts';
import {
  buildLlmCharacterAndLoraContext,
  interpolatePromptTemplate,
  sanitizeAgentPrompt,
} from './llmPromptUtils.ts';
import { extractBatchConceptAnchors } from './batchPromptVerification.ts';

export function buildOfflineFallbackShots(params: {
  theme: string;
  basePromptTemplate: string;
  characterName: string;
  characterNames?: string[];
  preserveTriggerTokens?: string[];
  isDualCharacter?: boolean;
  count: number;
}): string[] {
  const shotVariations = [
    'medium-wide environmental shot showing full styling and surroundings, dramatic lighting, 35mm lens',
    'medium three-quarter shot, expressive emotion and dynamic pose, rich atmospheric depth, 50mm lens',
    'intimate close-up portrait, sharp catchlights in eyes, shallow depth of field, 85mm lens',
    'low-angle three-quarter composition, dramatic rim lighting, vivid environmental texture',
    'tight medium-close framing, tense posture, moody directional highlights, 85mm lens',
    'candid motion shot, natural movement, layered foreground shadow, editorial color grading',
    'dramatic side-lit composition with crisp contrast, expressive mood, fine detail',
    'medium seated or crouched composition, environmental storytelling props, atmospheric light',
  ];

  const subjectPlaceholder = params.isDualCharacter ? 'the two subjects' : 'the subject';
  const sanitizeNames =
    params.characterNames && params.characterNames.length > 0
      ? params.characterNames
      : params.characterName;

  const fallbackPrompts: string[] = [];
  for (let i = 0; i < params.count; i++) {
    const variation = shotVariations[i % shotVariations.length];
    const rawPrompt = interpolatePromptTemplate(params.basePromptTemplate, {
      characterName: subjectPlaceholder,
      loraSummary: '',
      theme: `${params.theme}, ${variation}`,
    });
    fallbackPrompts.push(sanitizeAgentPrompt(rawPrompt, sanitizeNames, params.preserveTriggerTokens));
  }
  return fallbackPrompts;
}

/**
 * Extracts up to the 3 most recent non-empty user messages from chat history so specific
 * wardrobe, expression, or setting requests are never lost if a concept box summarized them.
 */
function extractRecentUserDirection(
  chatMessages?: Array<{ role: string; content: string }>
): string[] {
  if (!Array.isArray(chatMessages) || chatMessages.length === 0) return [];
  return chatMessages
    .filter((m) => m && m.role === 'user' && typeof m.content === 'string' && m.content.trim())
    .slice(-3)
    .map((m) => m.content.trim());
}

/**
 * Adapts a Batch Expansion preset (which may mention <shot_1>...</shot_{count}> from legacy
 * settings) into clean pacing/framing direction for authoring one shot at a time.
 */
function cleanBatchDirectiveForSingleShot(rawDirective: string): string {
  return rawDirective
    .replace(/^\s*\d+\.\s*Output Format:.*$/gim, '')
    .replace(/<shot(?:_\d+|_\{count\})?>[\s\S]*?<\/shot(?:_\d+|_\{count\})?>/gi, '')
    .trim();
}

export function buildShotDirectorSystemPrompt(params: {
  shotNumber: number;
  totalShots: number;
  characterBlock: string | null;
  attachedLoraBlock: string | null;
  hasNonCharacterLoras: boolean;
  requireLoraCheck: boolean;
  lockedLoraCheck: string | null;
  cleanedDirective: string;
  wantsRearView: boolean;
  isDualCharacter?: boolean;
  hasDualTriggers?: boolean;
}): string {
  const {
    shotNumber,
    totalShots,
    characterBlock,
    attachedLoraBlock,
    hasNonCharacterLoras,
    requireLoraCheck,
    lockedLoraCheck,
    cleanedDirective,
    wantsRearView,
    isDualCharacter = false,
    hasDualTriggers = false,
  } = params;

  const corePrompt = [
    `You are an expert photography director and text-to-image prompt writer authoring Shot ${shotNumber} of ${totalShots} in a cohesive photo set.`,
    '',
    '## Shot Prompt Rules',
    '1. Length & Structure (~80–140 words; zero poetic filler): Write ONE dense, self-contained paragraph inside <proposed_prompt>...</proposed_prompt> following this exact 5-part order:',
    '   1) Medium & Camera Framing/Angle: photographic or artistic medium, lens look, shot distance, and viewing angle.',
    isDualCharacter
      ? '   2) Subjects’ Actions, Spatial Placement & Interaction: clearly frame BOTH Subject 1 and Subject 2 with distinct positions (e.g., left/right or foreground/midground), observable postures, limb placement, distinct facial expressions, and physical interaction or eye-line.'
      : '   2) Subject Action, Posture & Contact Points: observable body orientation, limb placement, facial expression, and physical contact with surfaces.',
    isDualCharacter
      ? '   3) Wardrobe, Styling, Hairstyle & Makeup (Both Subjects): specify exact garments, fabrics, colors, state of undress/partial nudity, footwear, accessories, hairstyle, and makeup clearly for Subject 1 and Subject 2 so their traits never blur together.'
      : '   3) Wardrobe, Styling, Hairstyle & Makeup: exact garments, fabrics, colors, state of undress/partial nudity, footwear, accessories, hairstyle, and makeup.',
    '   4) Environment & Fixed Spatial Props: specific room or outdoor surfaces plus 3–5 fixed props with their spatial positions.',
    '   5) Lighting, Color Palette & Atmosphere: primary light sources, direction, color temperature, and palette.',
    '2. Mandatory Anchor Fidelity & Anti-Sanitization:',
    '   - Every shot MUST explicitly depict ALL user-requested wardrobe or state of undress (e.g. topless, bare chest, specific underwear/lingerie, or exact outfits), facial expression/emotion, and genre/setting atmosphere—never soften, sanitize, generalize, or omit them.',
    wantsRearView
      ? '   - Honor the requested rear/behind framing while still keeping requested styling and setting explicit.'
      : isDualCharacter
        ? '   - Keep BOTH Subject 1 and Subject 2 clearly visible in frame—never drop or crop out the second subject, and never turn them away with their backs to the camera if doing so hides requested facial expressions or wardrobe/undress.'
        : '   - Never turn the subject away with her back to the camera or push her into a tiny far-off silhouette if doing so hides requested facial expression or wardrobe/undress. Even in wide establishing shots, keep the subject close enough and angled so her emotion, state of undress/wardrobe, and surroundings are clearly visible.',
    '3. Identity & Naming Safety:',
    isDualCharacter && hasDualTriggers
      ? '   - Never include model/LoRA filenames (such as .safetensors) or unmapped personal names inside <proposed_prompt>; DO bind each subject’s exact Trigger Token from DUAL-CHARACTER MODE directly beside their spatial/physical description so each LoRA maps to the right person.'
      : '   - Never include character names or model/LoRA filenames (such as .safetensors) inside <proposed_prompt>.',
    isDualCharacter
      ? '   - Keep Subject 1 and Subject 2 visually distinct using each Character Profile’s contrasting traits (hair color, skin tone, build, signature marks) without copying facial geometry verbatim.'
      : '   - When a Character Profile is attached, match gender/pronouns and key traits (hair color, skin tone, build, signature marks) naturally without copying facial geometry verbatim.',
    '4. Krea 2 Visual Translation: Express every action, pose, and emotion through concrete spatial relationships, posture, contact points, and readable camera placement.',
    '5. No Cross-References: Never write meta text such as "same outfit as shot 1" or "Shot 2:"; describe every visual element fresh inside the prompt.',
  ].join('\n');

  const loraRule = requireLoraCheck
    ? [
        'ATTACHED LORA SELF-CHECK:',
        '- Before <proposed_prompt>, emit <lora_check>...</lora_check> listing the concrete visual elements (setting, architecture, wardrobe, props, lighting, or photographic texture) from the Attached non-character LoRA(s) that MUST appear in every shot.',
        '- Explicitly weave those visual elements into <proposed_prompt> without displacing the user’s requested wardrobe, emotion, or setting.',
      ].join('\n')
    : hasNonCharacterLoras
      ? [
          'ATTACHED LORA CONTINUITY:',
          '- Explicitly reflect the Attached non-character LoRA visual elements inside <proposed_prompt>.',
          lockedLoraCheck
            ? `- Required LoRA Cues: ${lockedLoraCheck.replace(/\s+/g, ' ').trim()}`
            : null,
        ]
          .filter(Boolean)
          .join('\n')
      : null;

  const directiveBlock = cleanedDirective
    ? `SET PACING & FRAMING DIRECTION (apply specifically to Shot ${shotNumber} of ${totalShots}):\n${cleanedDirective}`
    : null;

  return [corePrompt, characterBlock, attachedLoraBlock, loraRule, directiveBlock]
    .filter(Boolean)
    .join('\n\n');
}

/** Builds the per-shot user prompt including mandatory user anchors and prior shots for variety. */
export function buildShotDirectorUserPrompt(params: {
  shotNumber: number;
  totalShots: number;
  theme: string;
  recentUserMessages: string[];
  resolvedBaseStyle: string;
  hasNonCharacterLoras: boolean;
  nonCharacterLoraBlock: string | null;
  previousPrompts: string[];
  requireLoraCheck: boolean;
  matchedAnchorLabels: string[];
}): string {
  const {
    shotNumber,
    totalShots,
    theme,
    recentUserMessages,
    resolvedBaseStyle,
    hasNonCharacterLoras,
    nonCharacterLoraBlock,
    previousPrompts,
    requireLoraCheck,
    matchedAnchorLabels,
  } = params;

  const userLines: string[] = [
    `Write ONLY Shot ${shotNumber} of ${totalShots} as one dense, standalone ~80–140 word image prompt.`,
    '',
    'Set Concept / Theme:',
    theme.trim(),
  ];

  const distinctUserTurns = recentUserMessages.filter(
    (msg) => msg.trim().toLowerCase() !== theme.trim().toLowerCase()
  );
  if (distinctUserTurns.length > 0) {
    userLines.push(
      '',
      'Original User Direction (preserve every specific wardrobe item, state of undress, facial emotion, and setting mood verbatim unless superseded):',
      ...distinctUserTurns.map((m) => `- ${m}`)
    );
  }

  if (matchedAnchorLabels.length > 0) {
    userLines.push(
      '',
      `Mandatory Visible Elements Required in Shot ${shotNumber}: ${matchedAnchorLabels.join('; ')}.`
    );
  }

  if (resolvedBaseStyle && resolvedBaseStyle.trim() !== theme.trim()) {
    userLines.push('', 'Visual Style Foundation:', resolvedBaseStyle.trim());
  }

  if (hasNonCharacterLoras && nonCharacterLoraBlock) {
    userLines.push('', nonCharacterLoraBlock);
  }

  if (previousPrompts.length > 0) {
    userLines.push(
      '',
      `Already Written Shots in This Set (choose a distinctly different camera framing, viewing angle, pose, and action for Shot ${shotNumber} while keeping mandatory wardrobe/mood anchors intact):`,
      ...previousPrompts.map((p, idx) => `Shot ${idx + 1}: ${p}`)
    );
  }

  const formatHint = requireLoraCheck
    ? 'Return ONLY <lora_check>...</lora_check> followed by <proposed_prompt>...</proposed_prompt> with no extra commentary.'
    : 'Return ONLY <proposed_prompt>...</proposed_prompt> with no extra commentary or <shot_N> tags.';
  userLines.push('', formatHint);

  return userLines.join('\n');
}

/** Resolves character/LoRA prompt blocks, directives, and offline fallback shots for a batch. */
export function prepareBatchContext(params: {
  characters?: LlmCharacterContextInput[];
  characterName: string;
  characterDescription?: string;
  characterPhysicalDescription?: string;
  loraNames: string[];
  theme: string;
  count: number;
  basePromptTemplate: string;
  expansionDirective?: string;
  chatMessages?: Array<{ role: string; content: string }>;
}) {
  const settings = getLmStudioSettings();
  const count = Math.max(1, Math.min(20, Number(params.count) || 4));

  const {
    characterBlock,
    attachedLoraBlock,
    nonCharacterLoraBlock,
    hasNonCharacterLoras,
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

  const subjectPlaceholder = isDualCharacter ? 'the two subjects' : 'the subject';

  const resolvedBaseStyle =
    params.basePromptTemplate && params.basePromptTemplate.trim() !== '{theme}'
      ? interpolatePromptTemplate(params.basePromptTemplate, {
          characterName: subjectPlaceholder,
          loraSummary: '',
          theme: params.theme,
          count,
        })
      : '';

  const expansionDirectiveRaw =
    params.expansionDirective?.trim() ||
    settings.batchExpansionPrompt ||
    DEFAULT_BATCH_EXPANSION_PROMPT;

  const interpolatedDirective = interpolatePromptTemplate(expansionDirectiveRaw, {
    characterName: subjectPlaceholder,
    loraSummary: '',
    theme: params.theme,
    count,
    basePrompt: resolvedBaseStyle || params.theme,
  });

  const cleanedDirective = cleanBatchDirectiveForSingleShot(interpolatedDirective);
  const recentUserMessages = extractRecentUserDirection(params.chatMessages);
  const fallbackShots = buildOfflineFallbackShots({
    theme: params.theme,
    basePromptTemplate: params.basePromptTemplate,
    characterName: params.characterName,
    characterNames: resolvedCharacterNames,
    preserveTriggerTokens,
    isDualCharacter,
    count,
  });

  const wantsRearView = extractBatchConceptAnchors(params.theme, recentUserMessages).wantsRearView;

  return {
    settings,
    count,
    resolvedBaseStyle,
    characterBlock,
    attachedLoraBlock,
    nonCharacterLoraBlock,
    hasNonCharacterLoras,
    isDualCharacter,
    resolvedCharacterNames,
    preserveTriggerTokens,
    cleanedDirective,
    recentUserMessages,
    fallbackShots,
    wantsRearView,
  };
}

export type PreparedBatchContext = ReturnType<typeof prepareBatchContext>;
