import { db } from '../../db.ts';
import type { LlmCharacterContextInput } from '../../../shared/types.ts';
import { interpolatePrompt } from '../../../shared/utils.ts';
import type { Wd14ExposureCues } from '../visualTaggerService.ts';
import {
  clampLlmContextText,
  formatLlmCharacterBlock,
  resolveLlmCharacterProfiles,
  sanitizeAgentPrompt,
  type MatchedCharacterLoraInfo,
} from './characterPromptContext.ts';

export { sanitizeAgentPrompt };

/**
 * Interpolates {character}, {lora}, {theme}, {count}, {base_prompt} placeholders.
 */
export const interpolatePromptTemplate = interpolatePrompt;

export function normalizeLoraMatchKey(value: string): string {
  return value
    .trim()
    .replace(/^@+/, '')
    .replace(/\\/g, '/')
    .split('/')
    .pop()!
    .replace(/\.(?:safetensors|ckpt|pt|bin)$/i, '')
    .toLowerCase();
}

/**
 * Builds a concise, token-efficient grounding block for active Character(s) (up to 2,
 * automatically switching into Dual-Character Mode when 2 subjects or 2 character LoRAs are active)
 * and attached LoRAs without leaking raw filenames or bloated Civitai HTML blobs.
 */
export function buildLlmCharacterAndLoraContext(params: {
  characters?: LlmCharacterContextInput[];
  characterName?: string;
  characterDescription?: string;
  characterPhysicalDescription?: string;
  loraNames?: string[];
}): {
  characterBlock: string | null;
  attachedLoraBlock: string | null;
  nonCharacterLoraBlock: string | null;
  hasNonCharacterLoras: boolean;
  isDualCharacter: boolean;
  resolvedCharacterNames: string[];
  preserveTriggerTokens: string[];
} {
  const attachedKeys = (params.loraNames || [])
    .map((l) => ({ raw: l, key: normalizeLoraMatchKey(l) }))
    .filter((entry) => Boolean(entry.key));

  const modelRows =
    attachedKeys.length > 0
      ? (db
          .prepare(
            `SELECT name, filename, lora_category, nickname, llm_description, trigger_word
             FROM models
             WHERE model_type = 'lora'`
          )
          .all() as Array<{
          name: string;
          filename: string;
          lora_category: string | null;
          nickname: string | null;
          llm_description: string | null;
          trigger_word: string | null;
        }>)
      : [];

  const charLoraRows =
    attachedKeys.length > 0
      ? (db
          .prepare(
            `SELECT cl.lora_name, cl.appearance_label, cl.lora_category, cl.trigger_word AS cl_trigger_word,
                    c.name AS character_name, c.description AS character_description,
                    c.physical_description AS character_physical_description
             FROM character_loras cl
             JOIN characters c ON c.id = cl.character_id`
          )
          .all() as Array<{
          lora_name: string;
          appearance_label: string | null;
          lora_category: string | null;
          cl_trigger_word: string | null;
          character_name: string;
          character_description: string | null;
          character_physical_description: string | null;
        }>)
      : [];

  const matchedCharLoras: MatchedCharacterLoraInfo[] = [];
  const attachedLines: string[] = [];
  const nonCharacterLines: string[] = [];
  const seenKeys = new Set<string>();

  for (const { raw, key } of attachedKeys) {
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);

    const matchedModel = modelRows.find(
      (m) =>
        normalizeLoraMatchKey(m.filename) === key ||
        normalizeLoraMatchKey(m.name) === key ||
        (m.nickname && normalizeLoraMatchKey(m.nickname) === key)
    );
    const matchedCharLora = charLoraRows.find(
      (cl) => normalizeLoraMatchKey(cl.lora_name) === key
    );

    if (matchedCharLora) {
      const combinedTrigger = [matchedCharLora.cl_trigger_word, matchedModel?.trigger_word]
        .map((t) => (t || '').trim())
        .filter(Boolean)
        .join(', ');
      matchedCharLoras.push({
        characterName: matchedCharLora.character_name,
        characterDescription: matchedCharLora.character_description,
        characterPhysicalDescription: matchedCharLora.character_physical_description,
        appearanceLabel: matchedCharLora.appearance_label,
        triggerWord: combinedTrigger || null,
      });
    }

    const label =
      (matchedModel?.nickname || '').trim().replace(/^@+/, '') ||
      matchedModel?.name?.trim() ||
      raw.replace(/^.*[\\/]/, '').replace(/\.(?:safetensors|ckpt|pt|bin)$/i, '').trim();

    const rawCategory =
      matchedModel?.lora_category || matchedCharLora?.lora_category || 'unclassified';
    const catTag =
      rawCategory && rawCategory !== 'unclassified' ? ` [${rawCategory}]` : '';
    const desc = clampLlmContextText(matchedModel?.llm_description, 480);
    const variantNote =
      matchedCharLora?.appearance_label?.trim()
        ? `Variant: ${matchedCharLora.appearance_label.trim()}`
        : '';

    const detailParts = [variantNote, desc].filter(Boolean);
    const formattedLine =
      detailParts.length > 0
        ? `- ${label}${catTag}: ${detailParts.join(' — ')}`
        : `- ${label}${catTag}`;
    attachedLines.push(formattedLine);

    const isCharCategory =
      Boolean(matchedCharLora) || rawCategory.trim().toLowerCase() === 'character';
    if (!isCharCategory) {
      nonCharacterLines.push(formattedLine);
    }
  }

  const resolvedProfiles = resolveLlmCharacterProfiles({
    characters: params.characters,
    characterName: params.characterName,
    characterDescription: params.characterDescription,
    characterPhysicalDescription: params.characterPhysicalDescription,
    matchedCharLoras,
  });

  const isDualCharacter = resolvedProfiles.length >= 2;
  const resolvedCharacterNames = resolvedProfiles.map((p) => p.name);
  // Preserve explicit character trigger tokens only in dual-character mode so inline binding stays intact
  const preserveTriggerTokens = isDualCharacter
    ? Array.from(new Set(resolvedProfiles.flatMap((p) => p.triggerWords)))
    : [];

  const characterBlock = formatLlmCharacterBlock(resolvedProfiles);

  const attachedLoraBlock =
    attachedLines.length > 0
      ? [
          isDualCharacter
            ? `Attached LoRAs (active in workflow—complement them in the scene without writing @handles or non-character trigger words inside the prompt):`
            : `Attached LoRAs (active in workflow—complement them in the scene without writing @handles or trigger words inside the prompt):`,
          ...attachedLines,
        ].join('\n')
      : null;

  const nonCharacterLoraBlock =
    nonCharacterLines.length > 0
      ? [
          `Active Non-Character LoRAs (reflect their concrete visual elements in the scene):`,
          ...nonCharacterLines,
        ].join('\n')
      : null;

  return {
    characterBlock,
    attachedLoraBlock,
    nonCharacterLoraBlock,
    hasNonCharacterLoras: nonCharacterLines.length > 0,
    isDualCharacter,
    resolvedCharacterNames,
    preserveTriggerTokens,
  };
}

/**
 * Extracts `<lora_check>...</lora_check>` scratchpad content from an LLM response if present.
 */
export function extractLoraCheckBlock(llmContent: string): string | null {
  const match = llmContent.match(
    /<lora_check>([\s\S]*?)(?:<\/lora_check>|(?=<selected_base>)|(?=<selected_preset>)|(?=<selected_loras>)|(?=<proposed_prompt>)|(?=<proposed_concept>)|(?=<shot_1>)|(?=<shot>))/i
  );
  if (!match || !match[1]) return null;
  const cleaned = match[1].trim();
  return cleaned.length > 0 ? cleaned : null;
}

const VERIFICATION_STOPWORDS = new Set([
  'about', 'above', 'across', 'active', 'added', 'after', 'again', 'against', 'along', 'also',
  'always', 'among', 'around', 'attached', 'avoid', 'background', 'because', 'before', 'behind',
  'being', 'below', 'between', 'blend', 'both', 'bring', 'build', 'camera', 'category', 'character',
  'check', 'clear', 'clearly', 'close', 'color', 'colors', 'combine', 'complement', 'composition',
  'concept', 'conflict', 'conflicting', 'create', 'depict', 'describe', 'description', 'design',
  'detail', 'details', 'discard', 'drop', 'dropped', 'during', 'effect', 'element', 'elements',
  'emphasis', 'ensure', 'environment', 'every', 'feature', 'features', 'female', 'figure', 'filter',
  'first', 'focus', 'frame', 'framing', 'front', 'general', 'generic', 'girl', 'given', 'great',
  'handle', 'having', 'heavy', 'highlight', 'image', 'include', 'including', 'incorporate',
  'instead', 'into', 'keep', 'keeping', 'krea2', 'light', 'lighting', 'like', 'lora', 'loras',
  'looks', 'make', 'making', 'match', 'matching', 'medium', 'mention', 'model', 'models', 'motif',
  'motifs', 'must', 'natural', 'never', 'notes', 'object', 'optional', 'other', 'outfit', 'overall',
  'person', 'photo', 'photograph', 'photography', 'place', 'play', 'point', 'portrait', 'pose',
  'present', 'primary', 'priority', 'profile', 'prompt', 'quality', 'random', 'rather', 'realistic',
  'render', 'require', 'required', 'retain', 'rolled', 'rules', 'scene', 'second', 'select',
  'selected', 'setting', 'setup', 'sharp', 'shoot', 'short', 'should', 'show', 'showcase',
  'showing', 'shows', 'single', 'small', 'specific', 'strong', 'style', 'styled', 'styling',
  'subject', 'subtle', 'suited', 'support', 'tags', 'tailor', 'theme', 'their', 'there', 'these',
  'they', 'thing', 'things', 'think', 'third', 'this', 'those', 'three', 'through', 'together',
  'token', 'tokens', 'toward', 'trait', 'traits', 'trigger', 'turbo', 'under', 'using', 'value',
  'values', 'visual', 'vivid', 'wardrobe', 'where', 'which', 'while', 'without', 'woman', 'words',
  'workflow', 'world', 'would', 'write',
]);

/**
 * Extracts concrete visual keywords from `<lora_check>` (excluding any "Drop/Discard/Skip" lines)
 * or fallback LoRA description block and checks whether the target prompt text reflects them.
 */
export function verifyPromptReflectsLoraCheck(
  prompt: string,
  loraCheck: string | null,
  fallbackLoraBlock?: string | null
): { passed: boolean; expectedKeywords: string[]; matchedKeywords: string[] } {
  const rawLines = (loraCheck || fallbackLoraBlock || '').split(/\r?\n/);

  // If the self-check explicitly notes a user-requested pivot/override away from an old LoRA, skip lines marked skipped/pivoted/dropped
  const sourceLines = rawLines
    .filter(
      (line) =>
        !/\b(?:drop|dropped|discard|discarded|ignore|ignored|remove|removed|skip|skipped|user\s+pivot|overridden)\s*:/i.test(
          line
        ) &&
        !/^attached\s+loras\b/i.test(line.trim()) &&
        !/^active\s+non-character\s+loras\b/i.test(line.trim())
    )
    .map((line) =>
      line
        .replace(/^(?:[-*•]\s*)?[^:\n]{1,50}:\s*/, '')
        .replace(/\[(?:concept|clothing|style|pose|lighting|character|unclassified)\]/gi, ' ')
    );

  const rawWords = sourceLines
    .join(' ')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^-+|-+$/g, ''))
    .filter((w) => w.length >= 4 && !VERIFICATION_STOPWORDS.has(w) && !/^\d+$/.test(w));

  const expectedKeywords = Array.from(new Set(rawWords));
  if (expectedKeywords.length < 2) {
    return { passed: true, expectedKeywords, matchedKeywords: expectedKeywords };
  }

  const promptLower = prompt.toLowerCase();
  const matchedKeywords = expectedKeywords.filter((kw) => {
    const stem = kw.length >= 6 ? kw.replace(/(?:ing|ed|es|s)$/, '') : kw;
    return promptLower.includes(kw) || (stem.length >= 4 && promptLower.includes(stem));
  });

  return {
    passed: matchedKeywords.length >= 1,
    expectedKeywords,
    matchedKeywords,
  };
}

/**
 * Extracts only permanent physical/identity tags from raw WD14 tags for Character Portrait analysis.
 */
export function extractCharacterIdentityTags(tags: string[]): string[] {
  const identityRegex =
    /^(?:1girl|1boy|solo|woman|man|mature female|mature male|girl|boy)$|\b(?:hair|eyes|skin|freckles|mole|scar|tattoo|fangs|pointy ears|elf ears|heterochromia|glasses|eyebrows|lips|eyelashes|cheek|jawline|bust|breasts|chest|hips|waist|thighs|build|slender|curvy|voluptuous|petite|athletic|muscular|plump|toned|abs|tall|short|tan|tanlines|caucasian|asian|latina|ebony)\b/i;
  const excludeTemporaryRegex =
    /\b(?:looking at|smile|smiling|blush|open mouth|closed eyes|winking|parted lips|sitting|standing|lying|kneeling|shirt|dress|skirt|jacket|bikini|lingerie|bra|panties|stockings|shoes|boots|hat|background|indoors|outdoors|lighting|shadow)\b/i;

  return tags.filter((tag) => identityRegex.test(tag) && !excludeTemporaryRegex.test(tag));
}

/**
 * Pre-filters WD14 tags when a character is attached in Quick Gen:
 * strips only hair color and eye color tags while preserving expressions, poses, clothing, and props.
 */
export function filterCharacterIdentityTags(tags: string[]): string[] {
  const hairColorRegex =
    /\b(?:blonde|blond|brown|dark[\s_]brown|light[\s_]brown|black|red|pink|blue|dark[\s_]blue|light[\s_]blue|green|purple|light[\s_]purple|orange|silver|grey|gray|white|aqua|platinum|auburn|chestnut|ginger|multicolored|two-tone|streaked|colored|gradient|bleached)[\s_]+hair\b/i;

  const eyeColorRegex =
    /\b(?:blue|brown|green|red|yellow|purple|aqua|amber|grey|gray|pink|orange|black|golden|hazel|multicolored)[\s_]+eyes\b|\bheterochromia\b/i;

  return tags.filter((tag) => !hairColorRegex.test(tag) && !eyeColorRegex.test(tag));
}

/**
 * Post-processes an interrogated prompt when a character is selected, scoped strictly
 * to hair color and eye color so object/prop/setting descriptors remain untouched.
 */
export function stripCharacterPhysicalTraits(prompt: string): string {
  let cleaned = prompt;
  const hairColors =
    '(?:platinum\\s+blonde|strawberry\\s+blonde|dirty\\s+blonde|ash\\s+blonde|golden\\s+blonde|light\\s+brown|dark\\s+brown|jet[\\s-]black|raven[\\s-]black|fiery\\s+red|chestnut\\s+brown|copper|ginger|auburn|chestnut|mahogany|brunette|blonde|blond|brown|black|red|pink|blue|green|purple|teal|cyan|orange|lavender|silver|grey|gray|white|pastel|dyed|bleached)';
  const hairNouns =
    '(?:hair|locks|tresses|curls|waves|strands|ponytail|twintails|braid|braids|bun|bangs)';
  const hairStyleMid =
    '(?:(?:long|short|medium|shoulder-length|waist-length|wavy|curly|straight|messy|tousled|braided|flowing|sleek|layered|cropped|shoulder\\s+length)\\s+){0,2}';

  cleaned = cleaned.replace(
    new RegExp(`\\b${hairColors}\\s+(?=${hairStyleMid}${hairNouns}\\b)`, 'gi'),
    ''
  );
  cleaned = cleaned.replace(
    /\b(?:blonde-haired|blond-haired|brown-haired|dark-haired|black-haired|red-haired|silver-haired|white-haired|pink-haired|blue-haired|raven-haired|ginger-haired|auburn-haired)\b/gi,
    ''
  );
  cleaned = cleaned.replace(
    /\b(?:blonde|blond|brunette|redhead)\s+(?=(?:woman|man|girl|boy|person|subject|female|male|model|figure)\b)/gi,
    ''
  );
  cleaned = cleaned.replace(/\bwith\s+hair\b/gi, '');

  cleaned = cleaned.replace(
    /\b(?:and\s+)?(?:with\s+)?(?:piercing\s+|bright\s+|deep\s+|warm\s+|dark\s+|light\s+|striking\s+|vivid\s+|pale\s+|glowing\s+)?(?:blue|brown|green|hazel|amber|grey|gray|violet|purple|crimson|red|golden|yellow|aqua|emerald|sapphire)\s+eyes\b/gi,
    ''
  );
  cleaned = cleaned.replace(
    /\b(?:blue-eyed|brown-eyed|green-eyed|hazel-eyed|dark-eyed|amber-eyed|grey-eyed|gray-eyed|violet-eyed|red-eyed|heterochromia)\b/gi,
    ''
  );

  cleaned = cleaned
    .replace(/\bwith\s+(?:and|in|on|at|wearing|dressed)\b/gi, (m) => m.replace(/^with\s+/i, ''))
    .replace(/\bwith\s*[,.;:]/gi, ',')
    .replace(/,\s*and\s*,/gi, ',')
    .replace(/\band\s*[,.;:]/gi, ',')
    .replace(/\(\s*\)/g, '')
    .replace(/\s*,\s*,+/g, ',')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return cleaned;
}

/**
 * Ensures high-confidence WD14 nudity/anatomical exposure tags are never silently skipped
 * or reduced to vague euphemisms in an interrogated Vision LLM prompt.
 */
export function mergeMissedExposureCues(
  prompt: string,
  cues: Wd14ExposureCues | null | undefined
): string {
  if (!cues?.hasNudityOrExplicit || cues.highConfidenceTags.length === 0) {
    return prompt;
  }

  const tags = new Set(cues.highConfidenceTags.map((t) => t.toLowerCase()));
  const additions: string[] = [];

  if (tags.has('completely nude')) {
    if (!/\b(?:completely\s+nude|fully\s+nude|entirely\s+nude|fully\s+naked)\b/i.test(prompt)) {
      if (!/\b(?:nude|naked)\b/i.test(prompt)) additions.push('completely nude');
    }
  } else if (tags.has('nude') || tags.has('naked')) {
    if (!/\b(?:nude|naked|unclothed|fully\s+undressed)\b/i.test(prompt)) {
      additions.push('nude');
    }
  }

  if (
    tags.has('topless') &&
    !/\b(?:topless|bare\s+breasts?|exposed\s+breasts?|shirtless)\b/i.test(prompt)
  ) {
    additions.push('topless');
  }
  if (
    tags.has('bottomless') &&
    !/\b(?:bottomless|no\s+pants|pantiless|exposed\s+(?:genitals?|vulva|pussy|penis))\b/i.test(
      prompt
    )
  ) {
    additions.push('bottomless');
  }
  if (
    (tags.has('nipples') || tags.has('areolae') || tags.has('areola')) &&
    !/\b(?:nipples?|areolae?)\b/i.test(prompt)
  ) {
    additions.push('exposed breasts and nipples');
  }
  if (
    (tags.has('pussy') || tags.has('vaginal')) &&
    !/\b(?:pussy|vulva|vagina|vaginal|labia|exposed\s+genitals?)\b/i.test(prompt)
  ) {
    additions.push('exposed vulva');
  }
  if (
    (tags.has('penis') || tags.has('testicles') || tags.has('erection')) &&
    !/\b(?:penis|cock|shaft|testicles|scrotum|erection|exposed\s+genitals?)\b/i.test(prompt)
  ) {
    additions.push('exposed penis');
  }
  if (tags.has('pubic hair') && !/\b(?:pubic\s+hair|pubic|trimmed\s+hair|bush)\b/i.test(prompt)) {
    additions.push('visible pubic hair');
  }
  if (
    tags.has('spread legs') &&
    !/\b(?:spread(?:ing)?\s+(?:her|his|their)?\s*legs|legs\s+(?:spread|apart|parted|wide))\b/i.test(
      prompt
    )
  ) {
    additions.push('legs spread wide');
  }
  if (
    (tags.has('panties aside') || tags.has('clothing aside')) &&
    !/\b(?:pulled\s+aside|pushed\s+aside|shifted\s+aside|aside)\b/i.test(prompt)
  ) {
    additions.push('clothing pulled aside');
  }
  if (
    (tags.has('no panties') || tags.has('no underwear')) &&
    !/\b(?:no\s+panties|no\s+underwear|pantiless|without\s+(?:panties|underwear))\b/i.test(prompt)
  ) {
    additions.push('no underwear');
  }
  if (tags.has('no bra') && !/\b(?:no\s+bra|braless|without\s+(?:a\s+)?bra)\b/i.test(prompt)) {
    additions.push('no bra');
  }
  if (
    tags.has('see-through') &&
    !/\b(?:see-through|sheer|transparent|translucent)\b/i.test(prompt)
  ) {
    additions.push('sheer see-through fabric');
  }

  if (additions.length === 0) return prompt;
  const trimmed = prompt.trim().replace(/[.,;:\s]+$/, '');
  return `${trimmed}, ${additions.join(', ')}`;
}
