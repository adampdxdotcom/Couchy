import { CivitaiTrpcClient } from '../core/civitaiTrpcClient.ts';
import type {
  CivitaiBaseModelType,
  CivitaiCommercialUseOption,
  CivitaiModelCategoryOption,
  CivitaiModelType,
} from '../../../../shared/civitaiUploadTypes.ts';

/** Canonical Civitai ModelType enum (LoRA variants first for quick selection). */
export const CIVITAI_MODEL_TYPES: readonly CivitaiModelType[] = [
  'LORA',
  'LoCon',
  'DoRA',
  'Checkpoint',
  'TextualInversion',
  'Hypernetwork',
  'AestheticGradient',
  'Controlnet',
  'Upscaler',
  'MotionModule',
  'VAE',
  'TextEncoder',
  'UNet',
  'CLIPVision',
  'Poses',
  'Wildcards',
  'Workflows',
  'ComfyWorkflows',
  'Detection',
  'VisionLanguage',
  'CLIP',
  'LLM',
  'Other',
];

/** Canonical Civitai primary model categories (stored as category tags in tagsOnModels). */
export const CIVITAI_MODEL_CATEGORIES: readonly CivitaiModelCategoryOption[] = [
  { name: 'character' },
  { name: 'style' },
  { name: 'concept' },
  { name: 'clothing' },
  { name: 'celebrity' },
  { name: 'poses' },
  { name: 'background' },
  { name: 'base model' },
  { name: 'tool' },
  { name: 'buildings' },
  { name: 'vehicle' },
  { name: 'objects' },
  { name: 'animal' },
  { name: 'assets' },
  { name: 'action' },
];

/** Active Civitai base models (popular LoRA targets first, followed by full /api/v1/enums list). */
export const CIVITAI_UPLOAD_BASE_MODELS: readonly string[] = [
  'Krea 2',
  'Krea 2 Turbo',
  'Flux.1 D',
  'Flux.1 S',
  'Flux.1 Krea',
  'Flux.1 Kontext',
  'Flux.2 D',
  'Flux.2 Klein 9B',
  'Flux.2 Klein 9B-base',
  'Flux.2 Klein 4B',
  'Flux.2 Klein 4B-base',
  'Flux.3',
  'Flux.3 Klein',
  'Flux.3 Klein-base',
  'Flux 3 Video',
  'SDXL 1.0',
  'SDXL Lightning',
  'SDXL Hyper',
  'Pony',
  'Pony V7',
  'Illustrious',
  'NoobAI',
  'SD 1.5',
  'SD 1.5 LCM',
  'SD 1.5 Hyper',
  'SD 1.4',
  'SD 2.0',
  'SD 2.1',
  'SD 3.5',
  'SD 3.5 Large',
  'SD 3.5 Large Turbo',
  'SD 3.5 Medium',
  'Qwen',
  'Qwen 2',
  'Qwen 2.1',
  'Qwen 3',
  'Wan Video 1.3B t2v',
  'Wan Video 14B t2v',
  'Wan Video 14B i2v 480p',
  'Wan Video 14B i2v 720p',
  'Wan Video 2.2 TI2V-5B',
  'Wan Video 2.2 I2V-A14B',
  'Wan Video 2.2 T2V-A14B',
  'Wan Video 2.5 T2V',
  'Wan Video 2.5 I2V',
  'Wan Image 2.7',
  'Wan Video 2.7',
  'Wan Video 3.0',
  'ZImageTurbo',
  'ZImageBase',
  'Chroma',
  'HiDream',
  'HiDream-O1',
  'Hunyuan 1',
  'Hunyuan Video',
  'LTXV',
  'LTXV2',
  'LTXV 2.3',
  'LTXV 2.5',
  'Anima',
  'AuraFlow',
  'Boogu',
  'CogVideoX',
  'Ernie',
  'Grok',
  'HappyHorse',
  'Ideogram 4.0',
  'Kolors',
  'Lens',
  'Lumina',
  'MAI',
  'MageFlow',
  'MOSS Image',
  'Ming Image Design 0.1',
  'Ming Image Design Layer 0.1',
  'MiniMax H3',
  'MiniMax H3 Image',
  'MiniMax Music 3',
  'Mochi',
  'Muse Image',
  'PixArt a',
  'PixArt E',
  'Reve',
  'ACE Audio',
  'Sonilo',
  'Upscaler',
  'Other',
];

export const CIVITAI_BASE_MODEL_TYPES: readonly CivitaiBaseModelType[] = [
  'Standard',
  'Inpainting',
  'Refiner',
  'Pix2Pix',
];

export const CIVITAI_ATTESTATION_BASE_MODELS: readonly string[] = ['MiniMax H3'];

export const CIVITAI_COMMERCIAL_USE_OPTIONS: readonly CivitaiCommercialUseOption[] = [
  'Image',
  'RentCivit',
  'Rent',
  'Sell',
  'SellMerge',
  'None',
];

const BASE_MODEL_TYPE_SET = new Set<string>(CIVITAI_BASE_MODEL_TYPES);

interface CachedLiveEnums {
  fetchedAt: number;
  modelTypes: CivitaiModelType[];
  baseModels: string[];
  baseModelTypes: CivitaiBaseModelType[];
  modelCategories: CivitaiModelCategoryOption[];
}

const ENUM_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
let liveEnumsCache: CachedLiveEnums | null = null;

function mergeOrderedUnique(primary: readonly string[], extras: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const list of [primary, extras]) {
    for (const raw of list) {
      const clean = String(raw || '').trim();
      if (!clean || seen.has(clean)) continue;
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

/** Returns cached live category entries when available, or falls back to static defaults. */
export function getCachedCivitaiModelCategories(): CivitaiModelCategoryOption[] {
  return liveEnumsCache?.modelCategories ?? [...CIVITAI_MODEL_CATEGORIES];
}

/**
 * Fetches live Civitai enums (/api/v1/enums) and official Model categories (tag.getAll)
 * with a 1-hour in-memory cache, gracefully falling back to built-in lists on any error.
 */
export async function getLiveCivitaiUploadOptions(
  apiKey?: string,
  fetchFn: typeof fetch = fetch
): Promise<{
  modelTypes: CivitaiModelType[];
  baseModels: string[];
  baseModelTypes: CivitaiBaseModelType[];
  modelCategories: CivitaiModelCategoryOption[];
}> {
  if (liveEnumsCache && Date.now() - liveEnumsCache.fetchedAt < ENUM_CACHE_TTL_MS) {
    return {
      modelTypes: liveEnumsCache.modelTypes,
      baseModels: liveEnumsCache.baseModels,
      baseModelTypes: liveEnumsCache.baseModelTypes,
      modelCategories: liveEnumsCache.modelCategories,
    };
  }

  let modelTypes: CivitaiModelType[] = [...CIVITAI_MODEL_TYPES];
  let baseModels: string[] = [...CIVITAI_UPLOAD_BASE_MODELS];
  let baseModelTypes: CivitaiBaseModelType[] = [...CIVITAI_BASE_MODEL_TYPES];
  let modelCategories: CivitaiModelCategoryOption[] = CIVITAI_MODEL_CATEGORIES.map((c) => ({ ...c }));

  // 1. Public /api/v1/enums (base models, model types, base model types)
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const res = await fetchFn('https://civitai.com/api/v1/enums', {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));

    if (res.ok) {
      const json = (await res.json()) as {
        ModelType?: string[];
        ActiveBaseModel?: string[];
        BaseModelType?: string[];
      };
      if (Array.isArray(json.ActiveBaseModel) && json.ActiveBaseModel.length > 0) {
        baseModels = mergeOrderedUnique(CIVITAI_UPLOAD_BASE_MODELS, json.ActiveBaseModel);
      }
      if (Array.isArray(json.ModelType) && json.ModelType.length > 0) {
        modelTypes = mergeOrderedUnique(CIVITAI_MODEL_TYPES, json.ModelType) as CivitaiModelType[];
      }
      if (Array.isArray(json.BaseModelType) && json.BaseModelType.length > 0) {
        const valid = json.BaseModelType.filter((t): t is CivitaiBaseModelType =>
          BASE_MODEL_TYPE_SET.has(t)
        );
        if (valid.length > 0) baseModelTypes = valid;
      }
    }
  } catch {
    // Use built-in fallback lists when offline or rate-limited
  }

  // 2. Authenticated tag.getAll for official Model Category tag IDs & names
  const cleanKey = (apiKey || '').trim();
  if (cleanKey) {
    try {
      const trpc = new CivitaiTrpcClient(cleanKey, { fetchFn });
      const raw = await trpc.query<{ items?: Array<{ id?: number; name?: string }> }>('tag.getAll', {
        entityType: ['Model'],
        categories: true,
        limit: 100,
      });
      const items = Array.isArray(raw?.items) ? raw.items : [];
      if (items.length > 0) {
        const byName = new Map<string, CivitaiModelCategoryOption>();
        for (const item of items) {
          const name = String(item?.name || '').trim().toLowerCase();
          if (!name) continue;
          const id = Number(item?.id);
          byName.set(name, Number.isInteger(id) && id > 0 ? { id, name } : { name });
        }
        // Keep popular default order first, then append any newly added Civitai categories
        const ordered: CivitaiModelCategoryOption[] = [];
        for (const def of CIVITAI_MODEL_CATEGORIES) {
          const matched = byName.get(def.name);
          if (matched) {
            ordered.push(matched);
            byName.delete(def.name);
          }
        }
        for (const extra of byName.values()) {
          ordered.push(extra);
        }
        if (ordered.length > 0) {
          modelCategories = ordered;
        }
      }
    } catch {
      // Keep fallback category names
    }
  }

  liveEnumsCache = {
    fetchedAt: Date.now(),
    modelTypes,
    baseModels,
    baseModelTypes,
    modelCategories,
  };

  return { modelTypes, baseModels, baseModelTypes, modelCategories };
}

/** Clears cached live enums (useful for unit tests). */
export function clearCivitaiUploadOptionsCache(): void {
  liveEnumsCache = null;
}
