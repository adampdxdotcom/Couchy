import type { CharacterSuggestionSource } from '../../../shared/galleryTypes.ts';

export interface CharacterLoraRule {
  lname: string;
  baseName: string;
  hashLower: string | null;
  triggerWord: string;
  appearanceLabel: string;
}

export interface ImageLoraEntry {
  lname: string;
  baseName: string;
  hashLower: string | null;
}

export interface CharacterPromptTerm {
  term: string;
  termLower: string;
  isCommonWord: boolean;
  regex: RegExp;
}

export interface CharacterSuggestionMatch {
  source: CharacterSuggestionSource;
  confidence: number;
  reason: string;
}

/**
 * Common English color, nature, season, and trait words that frequently double as character
 * names and cause false-positive prompt matches when used descriptively (e.g., "violet dress").
 */
const COMMON_AMBIGUOUS_NAME_WORDS = new Set([
  // Colors & shades
  'violet', 'amber', 'ruby', 'jade', 'rose', 'scarlet', 'crimson', 'hazel', 'olive',
  'indigo', 'ivory', 'ebony', 'coral', 'pearl', 'sage', 'ginger', 'ash', 'silver',
  'gold', 'cobalt', 'cyan', 'aqua', 'lilac', 'lavender', 'magenta', 'maroon', 'teal',
  'plum', 'peach', 'cherry', 'cinnamon', 'brandy', 'sienna', 'ochre', 'azure', 'beige',
  'blush', 'copper', 'bronze', 'emerald', 'sapphire', 'amber', 'garnet', 'onyx', 'opal',
  'topaz', 'jasper',
  // Seasons, months & nature
  'summer', 'autumn', 'winter', 'spring', 'april', 'may', 'june', 'august', 'ivy',
  'lily', 'iris', 'daisy', 'poppy', 'holly', 'willow', 'clover', 'fern', 'meadow',
  'brook', 'brooke', 'river', 'rain', 'storm', 'sky', 'skye', 'dawn', 'eve', 'star',
  'luna', 'aurora', 'flora', 'sunny', 'misty', 'raven', 'fox', 'robin', 'wren', 'fawn',
  'phoenix', 'ember', 'frost', 'blaze', 'shadow', 'spark', 'nova', 'echo',
  // Common nouns / traits
  'grace', 'faith', 'hope', 'joy', 'charity', 'mercy', 'honor', 'patience', 'harmony',
  'melody', 'destiny', 'serenity', 'angel', 'crystal', 'diamond', 'penny', 'candy',
  'honey', 'sugar', 'cookie', 'mocha', 'velvet', 'satin', 'lace', 'silk', 'denim',
]);

/** Adjectives/prepositions right before a color/nature word that strongly indicate descriptive use. */
const DESCRIPTIVE_PREFIX_RE =
  /(?:^|[\s,(])(deep|dark|light|pale|bright|vivid|neon|soft|muted|pastel|rich|warm|cool|dusty|icy|electric|glowing|shimmering|metallic|vibrant|subtle|faint|sheer|glossy|matte|dyed|tinted|stained|wearing|in|with|of)\s*$/i;

/** Nouns/participles right after a color/nature word that strongly indicate an object or color attribute. */
const DESCRIPTIVE_SUFFIX_RE =
  /^\s*(?:-|\s)+(hair|eyes?|lips?|lipstick|eyeshadow|makeup|nails?|skin|dress|gown|shirt|blouse|top|skirt|pants|jeans|shorts|jacket|coat|sweater|hoodie|lingerie|bra|panties|bikini|swimsuit|stockings|tights|socks|heels|shoes|boots|hat|scarf|gloves|ribbon|bow|choker|necklace|earrings?|ring|bracelet|glasses|outfit|attire|fabric|cloth|leather|lace|silk|satin|velvet|lighting|lights?|glow|hue|tint|tone|shade|colou?r|palette|gradient|backdrop|background|sky|clouds?|sunset|sunrise|fog|mist|smoke|aura|neon|flames?|fire|sparks?|petals?|flowers?|blossoms?|roses?|bouquet|leaves|foliage|gems?|gemstone|crystals?|jewelry|paint|ink|walls?|curtains?|carpet|couch|sofa|bed|sheets|pillows?|car|trim|accents?|highlights?|streaks?|tips|dyed|colou?red|tinted|lit|washed|hued|theme|style|filter)\b/i;

/** Prompt cues indicating multiple subjects are intentionally depicted in the same image. */
const MULTI_SUBJECT_PROMPT_RE =
  /\b([2-9]\s*(?:girls?|women|boys?|men|people|characters|persons)|two\s+(?:girls?|women|boys?|men|people|characters|friends)|three\s+(?:girls?|women|boys?|men|people)|couple|duo|pair\s+of|both\s+(?:women|girls|men|characters)|together\s+with|side\s+by\s+side|standing\s+next\s+to|group\s+(?:shot|photo|portrait))\b/i;

/** Tokens in an unlinked LoRA filename that suggest a style/color modifier rather than a character. */
const NON_CHARACTER_LORA_SUFFIX_RE =
  /(?:^|[_\-\s])(lighting|colou?r|palette|filter|style|theme|aesthetic|grade|grading|tint|glow|aura|preset|slider|detailer|enhancer)(?:$|[_\-\s])/i;

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Returns true if a term is a common English word frequently used outside character names. */
export function isCommonAmbiguousWord(term: string): boolean {
  return COMMON_AMBIGUOUS_NAME_WORDS.has(term.trim().toLowerCase());
}

/** Returns true if the positive prompt explicitly describes multiple people/characters. */
export function hasMultiSubjectPromptCues(prompt: string | null | undefined): boolean {
  if (!prompt) return false;
  return MULTI_SUBJECT_PROMPT_RE.test(prompt);
}

/** Builds reusable word-boundary regexes for a character's primary name and aliases (>= 3 chars). */
export function buildCharacterPromptTerms(name: string, aliases: string[]): CharacterPromptTerm[] {
  const seen = new Set<string>();
  const terms: CharacterPromptTerm[] = [];
  for (const raw of [name, ...aliases]) {
    const trimmed = raw.trim();
    if (trimmed.length < 3) continue;
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    const escaped = escapeRegex(trimmed);
    terms.push({
      term: trimmed,
      termLower: lower,
      isCommonWord: COMMON_AMBIGUOUS_NAME_WORDS.has(lower),
      regex: new RegExp(`(^|[^a-zA-Z0-9_])(${escaped})(?=$|[^a-zA-Z0-9_])`, 'gi'),
    });
  }
  return terms;
}

/** Extracts distinctive trigger words (>= 3 chars) configured on a character's linked LoRAs. */
export function buildCharacterTriggerTerms(charLoras: CharacterLoraRule[]): CharacterPromptTerm[] {
  const seen = new Set<string>();
  const out: CharacterPromptTerm[] = [];
  for (const cl of charLoras) {
    if (!cl.triggerWord) continue;
    // Support comma-separated trigger phrases while preserving multi-word triggers
    const pieces = cl.triggerWord
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length >= 3);
    for (const piece of pieces) {
      const lower = piece.toLowerCase();
      if (seen.has(lower) || COMMON_AMBIGUOUS_NAME_WORDS.has(lower)) continue;
      seen.add(lower);
      const escaped = escapeRegex(piece);
      out.push({
        term: piece,
        termLower: lower,
        isCommonWord: false,
        regex: new RegExp(`(^|[^a-zA-Z0-9_])(${escaped})(?=$|[^a-zA-Z0-9_])`, 'gi'),
      });
    }
  }
  return out;
}

/**
 * Checks whether a specific character-term match inside a prompt is surrounded by descriptive
 * color/clothing/lighting words (e.g., "violet dress", "deep violet lighting").
 */
function isDescriptiveContext(prompt: string, matchStart: number, matchEnd: number): boolean {
  const before = prompt.slice(Math.max(0, matchStart - 32), matchStart);
  const after = prompt.slice(matchEnd, Math.min(prompt.length, matchEnd + 32));
  if (DESCRIPTIVE_SUFFIX_RE.test(after)) return true;
  if (DESCRIPTIVE_PREFIX_RE.test(before)) return true;
  return false;
}

/**
 * Checks whether an unclaimed LoRA loaded on the image appears to be an unlinked version/variant
 * of this character's LoRA (e.g., `violet_krea_v2.safetensors` when only `violet_v1` is linked).
 */
export function matchUnlinkedCharacterLora(params: {
  imageLoras: ImageLoraEntry[];
  claimedLoraBasenames: Set<string>;
  promptTerms: CharacterPromptTerm[];
  triggerTerms: CharacterPromptTerm[];
}): CharacterSuggestionMatch | null {
  const { imageLoras, claimedLoraBasenames, promptTerms, triggerTerms } = params;
  if (imageLoras.length === 0) return null;

  const candidateTokens = [...triggerTerms, ...promptTerms];
  if (candidateTokens.length === 0) return null;

  for (const il of imageLoras) {
    if (!il.baseName || claimedLoraBasenames.has(il.baseName)) continue;
    const segments = il.baseName.split(/[_\-\s.]+/).filter(Boolean);
    if (segments.length === 0) continue;

    for (const cand of candidateTokens) {
      // Require exact stem match or token match (for common words, only match the leading token
      // and skip filenames that look like color/lighting/style LoRAs)
      const exactStem = il.baseName === cand.termLower;
      const tokenIdx = segments.indexOf(cand.termLower);
      if (!exactStem && tokenIdx === -1) continue;

      if (cand.isCommonWord) {
        if (tokenIdx !== 0 && !exactStem) continue;
        if (NON_CHARACTER_LORA_SUFFIX_RE.test(il.baseName)) continue;
      } else if (!exactStem && cand.termLower.length < 4) {
        continue;
      }

      return {
        source: 'lora_match',
        confidence: 0.9,
        reason: `Unlinked LoRA filename matched "${cand.term}": ${il.lname}`,
      };
    }
  }

  return null;
}

/**
 * Evaluates prompt text against a character's trigger words, name, and aliases using
 * tiered confidence scoring, common-word context dampening, and cross-character awareness.
 */
export function evaluatePromptSuggestion(params: {
  prompt: string | null;
  promptTerms: CharacterPromptTerm[];
  triggerTerms: CharacterPromptTerm[];
  characterHasLinkedLoras: boolean;
  otherCharacterConfirmed: boolean;
  hasMultiSubjectCues: boolean;
}): CharacterSuggestionMatch | null {
  const {
    prompt,
    promptTerms,
    triggerTerms,
    characterHasLinkedLoras,
    otherCharacterConfirmed,
    hasMultiSubjectCues,
  } = params;

  if (!prompt || !prompt.trim()) return null;

  const soloOtherConfirmed = otherCharacterConfirmed && !hasMultiSubjectCues;

  // 1. Distinctive linked-LoRA trigger word in prompt (strongest text signal: 85%)
  for (const tw of triggerTerms) {
    tw.regex.lastIndex = 0;
    if (tw.regex.test(prompt)) {
      // If another character is already confirmed on a solo prompt and this character's own LoRA
      // wasn't loaded, keep a cautious 60% instead of 85%
      const confidence = soloOtherConfirmed ? 0.6 : 0.85;
      return {
        source: 'prompt_alias',
        confidence,
        reason: `Prompt matched character trigger word: "${tw.term}"`,
      };
    }
  }

  // 2. Character name & aliases with ambiguity & cross-character awareness
  let bestMatch: CharacterSuggestionMatch | null = null;

  for (const item of promptTerms) {
    item.regex.lastIndex = 0;
    let sawAny = false;
    let sawNonDescriptive = false;
    let sawCapitalizedNonDescriptive = false;

    let m: RegExpExecArray | null;
    while ((m = item.regex.exec(prompt)) !== null) {
      sawAny = true;
      const prefixLen = m[1]?.length ?? 0;
      const matchedText = m[2] ?? '';
      const start = m.index + prefixLen;
      const end = start + matchedText.length;

      const descriptive = item.isCommonWord && isDescriptiveContext(prompt, start, end);
      if (!descriptive) {
        sawNonDescriptive = true;
        // Capitalized occurrence (e.g. "Violet smiling") is a much stronger proper-noun signal
        if (/^[A-Z]/.test(matchedText)) {
          sawCapitalizedNonDescriptive = true;
        }
      }
    }

    if (!sawAny) continue;

    let candidate: CharacterSuggestionMatch | null = null;

    if (item.isCommonWord) {
      // Every hit was a color/clothing/lighting description (e.g., "violet dress", "deep violet")
      if (!sawNonDescriptive) continue;

      if (sawCapitalizedNonDescriptive) {
        // Capitalized common-word name: suppress if another character is confirmed on a solo image
        // AND this character has its own linked LoRAs that weren't loaded
        if (soloOtherConfirmed && characterHasLinkedLoras) continue;
        candidate = {
          source: 'prompt_alias',
          confidence: soloOtherConfirmed ? 0.55 : 0.7,
          reason: `Prompt text matched character name/alias: "${item.term}"`,
        };
      } else {
        // Lowercase common word: suppress whenever another character is confirmed on a solo image
        // or when this character normally relies on linked LoRAs
        if (soloOtherConfirmed || characterHasLinkedLoras) continue;
        candidate = {
          source: 'prompt_alias',
          confidence: 0.45,
          reason: `Weak prompt match on common word: "${item.term}"`,
        };
      }
    } else {
      // Distinctive character name or alias (e.g., "Mallory", "Bridgette")
      if (soloOtherConfirmed && characterHasLinkedLoras) {
        candidate = {
          source: 'prompt_alias',
          confidence: 0.5,
          reason: `Prompt text matched character name/alias (another character LoRA active): "${item.term}"`,
        };
      } else {
        candidate = {
          source: 'prompt_alias',
          confidence: soloOtherConfirmed ? 0.6 : 0.75,
          reason: `Prompt text matched character name/alias: "${item.term}"`,
        };
      }
    }

    if (candidate && (!bestMatch || candidate.confidence > bestMatch.confidence)) {
      bestMatch = candidate;
    }
  }

  return bestMatch;
}
