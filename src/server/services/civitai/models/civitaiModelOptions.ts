import {
  CIVITAI_ATTESTATION_BASE_MODELS,
  CIVITAI_BASE_MODEL_TYPES,
  CIVITAI_COMMERCIAL_USE_OPTIONS,
  CIVITAI_MODEL_CATEGORIES,
  CIVITAI_MODEL_TYPES,
  CIVITAI_UPLOAD_BASE_MODELS,
  clearCivitaiUploadOptionsCache,
  getCachedCivitaiModelCategories,
  getLiveCivitaiUploadOptions,
} from './civitaiModelEnumCatalog.ts';
import type {
  CivitaiBaseModelType,
  CivitaiCheckpointType,
  CivitaiEarlyAccessConfig,
  CivitaiModelAvailability,
  CivitaiModelCategoryOption,
  CivitaiModelType,
  CivitaiUsageControl,
  CivitaiVersionStrengthSettings,
} from '../../../../shared/civitaiUploadTypes.ts';

export {
  CIVITAI_ATTESTATION_BASE_MODELS,
  CIVITAI_BASE_MODEL_TYPES,
  CIVITAI_COMMERCIAL_USE_OPTIONS,
  CIVITAI_MODEL_CATEGORIES,
  CIVITAI_MODEL_TYPES,
  CIVITAI_UPLOAD_BASE_MODELS,
  clearCivitaiUploadOptionsCache,
  getLiveCivitaiUploadOptions,
};

const MODEL_TYPE_SET = new Set<string>(CIVITAI_MODEL_TYPES);
const BASE_MODEL_TYPE_SET = new Set<string>(CIVITAI_BASE_MODEL_TYPES);
const DEFAULT_CATEGORY_NAMES = new Set<string>(CIVITAI_MODEL_CATEGORIES.map((c) => c.name));

export function normalizeCivitaiModelType(raw: unknown): CivitaiModelType {
  const s = String(raw || '').trim();
  return MODEL_TYPE_SET.has(s) ? (s as CivitaiModelType) : 'LORA';
}

export function normalizeCivitaiCheckpointType(raw: unknown): CivitaiCheckpointType | null {
  if (raw === 'Trained' || raw === 'Merge') return raw;
  return null;
}

export function normalizeCivitaiBaseModelType(raw: unknown): CivitaiBaseModelType | null {
  const s = String(raw || '').trim();
  return BASE_MODEL_TYPE_SET.has(s) ? (s as CivitaiBaseModelType) : null;
}

export function normalizeCivitaiUsageControl(raw: unknown): CivitaiUsageControl {
  return raw === 'Generation' ? 'Generation' : 'Download';
}

export function normalizeCivitaiAvailability(raw: unknown): CivitaiModelAvailability {
  return raw === 'Private' ? 'Private' : 'Public';
}

/**
 * Builds Civitai's `tagsOnModels` array by merging the optional primary category
 * (with its resolved Civitai tag ID when cached) and deduplicated user tags.
 */
export function buildCivitaiTagsOnModels(
  primaryCategory: string | null | undefined,
  tags: string[],
  knownCategories?: CivitaiModelCategoryOption[]
): Array<{ id?: number; name: string; isCategory?: boolean }> {
  const catalog = knownCategories ?? getCachedCivitaiModelCategories();
  const out: Array<{ id?: number; name: string; isCategory?: boolean }> = [];
  const seen = new Set<string>();

  const cleanCat = String(primaryCategory || '').trim().toLowerCase();
  if (cleanCat) {
    const matched = catalog.find((c) => c.name.toLowerCase() === cleanCat);
    out.push({
      ...(matched?.id ? { id: matched.id } : {}),
      name: cleanCat,
      isCategory: true,
    });
    seen.add(cleanCat);
  }

  for (const rawTag of tags) {
    const clean = String(rawTag || '').trim().toLowerCase();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push({ name: clean });
  }

  return out;
}

/**
 * Separates Civitai's `tagsOnModels` response into the single primary category
 * (`isCategory: true` or matching known category) and remaining freeform tags.
 */
export function splitCivitaiTagsAndCategory(rawTagsOnModels: unknown): {
  primaryCategory: string;
  tags: string[];
} {
  if (!Array.isArray(rawTagsOnModels)) {
    return { primaryCategory: '', tags: [] };
  }

  let primaryCategory = '';
  const nonCategoryTags: string[] = [];

  for (const entry of rawTagsOnModels) {
    const tagObj = (entry as any)?.tag ?? entry;
    const name = String(tagObj?.name ?? '').trim();
    if (!name) continue;
    const isCat = Boolean(tagObj?.isCategory || (entry as any)?.isCategory);
    if (isCat && !primaryCategory) {
      primaryCategory = name.toLowerCase();
    } else if (!isCat) {
      nonCategoryTags.push(name);
    }
  }

  // Fallback when API response omits `isCategory` flag on category tags
  if (!primaryCategory && nonCategoryTags.length > 0) {
    const idx = nonCategoryTags.findIndex((t) => DEFAULT_CATEGORY_NAMES.has(t.toLowerCase()));
    if (idx >= 0) {
      primaryCategory = nonCategoryTags[idx].toLowerCase();
      nonCategoryTags.splice(idx, 1);
    }
  }

  return { primaryCategory, tags: nonCategoryTags };
}

/** Parses and validates optional epochs (0..100000). */
export function parseOptionalEpochs(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.min(100000, Math.round(n));
}

function parseFiniteNum(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Number(n.toFixed(2)) : null;
}

/**
 * Normalizes LoRA recommended strength settings (`strength`, `minStrength`, `maxStrength`),
 * validating that `minStrength <= maxStrength` when both are provided.
 */
export function normalizeStrengthSettings(
  raw: CivitaiVersionStrengthSettings | null | undefined,
  onInvalid: (msg: string) => never
): CivitaiVersionStrengthSettings | null {
  if (!raw || typeof raw !== 'object') return null;
  const strength = parseFiniteNum(raw.strength);
  const minStrength = parseFiniteNum(raw.minStrength);
  const maxStrength = parseFiniteNum(raw.maxStrength);

  if (strength === null && minStrength === null && maxStrength === null) {
    return null;
  }
  if (minStrength !== null && maxStrength !== null && minStrength > maxStrength) {
    onInvalid('Min recommended strength cannot be greater than max strength.');
  }
  return {
    ...(strength !== null ? { strength } : {}),
    ...(minStrength !== null ? { minStrength } : {}),
    ...(maxStrength !== null ? { maxStrength } : {}),
  };
}

/**
 * Converts our UI Early Access config into Civitai's `paidAccess` + `rightsAffirmed` fields.
 * Returns `null` when Early Access is disabled so standard free uploads omit monetization fields.
 */
export function buildCivitaiPaidAccessPayload(
  raw: CivitaiEarlyAccessConfig | null | undefined,
  usageControl: CivitaiUsageControl,
  onInvalid: (msg: string) => never
): {
  paidAccess: {
    timeframeDays: number;
    terms: {
      download?: { price: number };
      generation?: { free: true } | { price?: number; trialLimit?: number };
      acceptsBlueBuzz?: boolean;
    };
  };
  rightsAffirmed: true;
} | null {
  if (!raw || !raw.enabled) return null;

  const timeframeDays = Math.round(Number(raw.timeframeDays));
  if (!Number.isFinite(timeframeDays) || timeframeDays < 1 || timeframeDays > 30) {
    onInvalid('Early Access duration must be between 1 and 30 days.');
  }
  if (!raw.rightsAffirmed) {
    onInvalid('Confirm monetization rights affirmation to enable Early Access.');
  }

  const terms: {
    download?: { price: number };
    generation?: { free: true } | { price?: number; trialLimit?: number };
    acceptsBlueBuzz?: boolean;
  } = {
    acceptsBlueBuzz: Boolean(raw.acceptsBlueBuzz),
  };

  if (usageControl === 'Download') {
    const dlPrice = Number(raw.downloadPrice);
    if (!Number.isFinite(dlPrice) || dlPrice < 100) {
      onInvalid('Early Access download price must be at least 100 Buzz.');
    }
    terms.download = { price: Math.round(dlPrice) };
  }

  if (raw.generationMode === 'free') {
    terms.generation = { free: true };
  } else {
    const genPrice =
      raw.generationPrice !== undefined && raw.generationPrice !== null && String(raw.generationPrice) !== ''
        ? Number(raw.generationPrice)
        : null;
    if (genPrice !== null && (!Number.isFinite(genPrice) || genPrice < 50)) {
      onInvalid('Early Access generation price must be at least 50 Buzz (or left blank to match download price).');
    }
    if (usageControl === 'Generation' && genPrice === null) {
      onInvalid('Early Access generation price (at least 50 Buzz) is required for generation-only versions.');
    }
    const trialLimit =
      raw.trialLimit !== undefined && raw.trialLimit !== null && String(raw.trialLimit) !== ''
        ? Math.max(0, Math.min(1000, Math.round(Number(raw.trialLimit))))
        : undefined;
    terms.generation = {
      ...(genPrice !== null ? { price: Math.round(genPrice) } : {}),
      ...(trialLimit !== undefined ? { trialLimit } : {}),
    };
  }

  return {
    paidAccess: { timeframeDays, terms },
    rightsAffirmed: true,
  };
}

/** Extracts editable Early Access config from Civitai's `version.paidAccess` read DTO. */
export function parseEarlyAccessFromVersion(rawPaidAccess: unknown): CivitaiEarlyAccessConfig | null {
  if (!rawPaidAccess || typeof rawPaidAccess !== 'object') return null;
  const pa = rawPaidAccess as any;
  const timeframeDays = Number(pa.timeframeDays);
  if (!Number.isFinite(timeframeDays) || timeframeDays <= 0) return null;

  const terms = pa.terms ?? {};
  const isFreeGen = Boolean(terms.generation?.free);
  const dlPrice = Number(terms.download?.price);
  const genPrice = Number(terms.generation?.price);
  const trial = Number(terms.generation?.trialLimit);

  return {
    enabled: true,
    timeframeDays: Math.round(timeframeDays),
    downloadPrice: Number.isFinite(dlPrice) && dlPrice > 0 ? Math.round(dlPrice) : null,
    generationMode: isFreeGen ? 'free' : 'paid',
    generationPrice: !isFreeGen && Number.isFinite(genPrice) && genPrice > 0 ? Math.round(genPrice) : null,
    trialLimit: !isFreeGen && Number.isFinite(trial) && trial >= 0 ? Math.round(trial) : null,
    acceptsBlueBuzz: Boolean(terms.acceptsBlueBuzz),
    rightsAffirmed: true,
  };
}
