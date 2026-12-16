import { filterCharacterIdentityTags, normalizeLoraMatchKey } from './llm/llmPromptUtils.ts';

export interface WeightedCandidate<T> {
  item: T;
  weight: number;
  cooldownKey?: string;
}

const recentCharacterIds: number[] = [];
const recentLoraKeys: string[] = [];
const recentCheckpointKeys: string[] = [];

export function getRecentCharacterIds(): readonly number[] {
  return recentCharacterIds;
}

export function getRecentLoraKeys(): readonly string[] {
  return recentLoraKeys;
}

export function getRecentCheckpointKeys(): string[] {
  return [...recentCheckpointKeys];
}

export function recordRecentRoll(
  charIds: number[],
  styleLoras: string[],
  checkpointName?: string | null
): void {
  for (const cid of charIds) {
    recentCharacterIds.unshift(cid);
  }
  if (recentCharacterIds.length > 4) recentCharacterIds.length = 4;

  for (const l of styleLoras) {
    const key = normalizeLoraMatchKey(l);
    if (!key) continue;
    recentLoraKeys.unshift(key);
  }
  if (recentLoraKeys.length > 6) recentLoraKeys.length = 6;

  if (checkpointName) {
    const ckptKey = normalizeLoraMatchKey(checkpointName);
    if (ckptKey) {
      recentCheckpointKeys.unshift(ckptKey);
      if (recentCheckpointKeys.length > 2) recentCheckpointKeys.length = 2;
    }
  }
}

export function getCheckpointCooldownTier(filename: string): 0 | 1 | 2 {
  const key = normalizeLoraMatchKey(filename);
  if (!key) return 0;
  if (recentCheckpointKeys[0] === key) return 1;
  if (recentCheckpointKeys[1] === key) return 2;
  return 0;
}

/**
 * Computes smoothed sublinear popularity weight so popular items are favored
 * without starving rarer characters, models, or tags.
 */
export function computeSublinearPopularityWeight(
  usageCount: number,
  favoriteCount = 0,
  isRecentlyUsed = false
): number {
  const base = 1 + Math.sqrt(Math.max(0, usageCount));
  const favBoost = favoriteCount > 0 ? 1 + Math.min(0.6, Math.sqrt(favoriteCount) * 0.15) : 1;
  const cooldownPenalty = isRecentlyUsed ? 0.15 : 1;
  return Math.max(0.05, base * favBoost * cooldownPenalty);
}

/** Picks one item randomly proportional to non-negative weights. */
export function pickWeightedItem<T>(candidates: WeightedCandidate<T>[]): T | null {
  if (candidates.length === 0) return null;
  const total = candidates.reduce((acc, c) => acc + Math.max(0.01, c.weight), 0);
  let target = Math.random() * total;
  for (const c of candidates) {
    target -= Math.max(0.01, c.weight);
    if (target <= 0) return c.item;
  }
  return candidates[candidates.length - 1].item;
}

export function normalizeBaseModelGroup(raw: string | null | undefined): string {
  const s = (raw || '').trim().toLowerCase();
  if (!s) return '';
  if (s.includes('krea') || s.includes('flux')) return 'flux';
  if (s.includes('pony')) return 'pony';
  if (s.includes('illustrious') || s.includes('noob')) return 'illustrious';
  if (s.includes('sdxl')) return 'sdxl';
  if (s.includes('sd 1.5') || s.includes('sd15') || s.includes('1.5')) return 'sd15';
  return s;
}

/** Filters candidate models/LoRAs to a target base-model architecture group, falling back to all rows if none match. */
export function filterCompatibleBaseGroup<T extends { base_model: string | null }>(
  rows: T[],
  preferredBaseGroup: string
): T[] {
  if (!preferredBaseGroup) return rows;
  const compatible = rows.filter((r) => {
    const g = normalizeBaseModelGroup(r.base_model);
    return !g || g === preferredBaseGroup;
  });
  return compatible.length > 0 ? compatible : rows;
}

/** Returns true if a tag describes gender, demographics, hair/eye color, or body anatomy. */
export function isIdentityOrDemographicTag(tag: string): boolean {
  const clean = tag.trim();
  if (!clean) return true;
  if (filterCharacterIdentityTags([clean]).length === 0) return true;
  if (
    /^(?:\d+\s*(?:girl|boy|female|male|other)s?|solo|multiple\s+(?:girls|boys|females|males)|woman|man|girl|boy|female|male|mature\s+(?:female|male)|female\s+focus|male\s+focus|looking\s+at\s+viewer|simple\s+background)$/i.test(
      clean
    )
  ) {
    return true;
  }
  return /\b(?:caucasian|white\s+skin|pale\s+skin|fair\s+skin|dark\s+skin|dark-skinned|tan\s+skin|olive\s+skin|ebony|asian|east\s+asian|japanese|korean|chinese|latina|latino|hispanic|african|indian|middle\s+eastern|arab|indigenous|biracial|mixed\s+race|hair|blonde|blond|brunette|redhead|eyes|heterochromia|freckles|skin|tanlines|breasts|bust|chest|hips|waist|thighs|curvy|petite|slender|voluptuous|muscular|athletic|chubby|plump)\b/i.test(
    clean
  );
}
