import crypto from 'crypto';
import { db } from '../../db.ts';
import { appConfig } from '../../config.ts';
import { CivitaiTrpcClient, CivitaiTrpcError } from './civitaiTrpcClient.ts';
import { getCivitaiUserProfile } from './civitaiUserProfileService.ts';
import { getCivitaiUploadedModelsPerformance } from './civitaiModelPerformanceService.ts';
import { listMyCivitaiArticles } from './civitaiArticlesService.ts';
import {
  CIVITAI_SHOWCASE_HIDDEN_ON,
  type AddItemToCivitaiShowcaseRequest,
  type AddItemToCivitaiShowcaseResponse,
  type CivitaiProfileSectionSetting,
  type CivitaiShowcaseCatalogItem,
  type CivitaiShowcaseClassicItem,
  type CivitaiShowcaseSection,
  type CivitaiShowcaseSectionType,
  type CivitaiShowcaseStateResponse,
  type SaveCivitaiShowcaseSectionsRequest,
} from '../../../shared/civitaiShowcaseTypes.ts';

const LIMITS = {
  maxSections: 10,
  maxItemsPerSection: 32,
  maxTitleLength: 60,
  maxButtonLabelLength: 30,
} as const;

const VALID_TYPES = new Set<CivitaiShowcaseSectionType>(['Model', 'Article', 'Image']);
const SECTION_ID_REGEX = /^[A-Za-z0-9_-]{1,32}$/;

export class CivitaiShowcaseValidationError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'CivitaiShowcaseValidationError';
    this.status = status;
  }
}

function getApiKeyOrThrow(): string {
  const apiKey = (appConfig.civitaiApiKey || '').trim();
  if (!apiKey) {
    throw new CivitaiShowcaseValidationError(
      'CIVITAI_API_KEY is not configured. Add it in Settings first.',
      400
    );
  }
  return apiKey;
}

/** Validates Civitai button URLs (relative `/path` or clean `https://` URL without credentials). */
function isValidShowcaseButtonUrl(url: string): boolean {
  if (!url || /[\s\u0000-\u001f\u007f]/.test(url)) return false;
  if (url.startsWith('/')) return !url.startsWith('//') && !url.includes('\\');
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function normalizeSection(raw: CivitaiShowcaseSection): CivitaiShowcaseSection {
  const id = String(raw?.id || '').trim();
  if (!SECTION_ID_REGEX.test(id)) {
    throw new CivitaiShowcaseValidationError(
      `Invalid showcase section ID "${id}". Use 1–32 letters, numbers, dashes, or underscores.`
    );
  }
  const type = raw?.type as CivitaiShowcaseSectionType;
  if (!VALID_TYPES.has(type)) {
    throw new CivitaiShowcaseValidationError(`Unsupported showcase section type "${String(type)}".`);
  }
  const title = String(raw?.title || '').trim();
  if (!title || title.length > LIMITS.maxTitleLength) {
    throw new CivitaiShowcaseValidationError(
      `Section title must be 1–${LIMITS.maxTitleLength} characters.`
    );
  }

  const rawItems = Array.isArray(raw?.items) ? raw.items : [];
  const seenItems = new Set<number>();
  const items: number[] = [];
  for (const val of rawItems) {
    const num = Number(val);
    if (!Number.isInteger(num) || num <= 0) continue;
    if (seenItems.has(num)) continue;
    seenItems.add(num);
    items.push(num);
    if (items.length >= LIMITS.maxItemsPerSection) break;
  }

  const out: CivitaiShowcaseSection = { id, type, title, items };

  if (raw?.button && (raw.button.label?.trim() || raw.button.url?.trim())) {
    const label = String(raw.button.label || '').trim();
    const url = String(raw.button.url || '').trim();
    if (!label || label.length > LIMITS.maxButtonLabelLength) {
      throw new CivitaiShowcaseValidationError(
        `Button label must be 1–${LIMITS.maxButtonLabelLength} characters.`
      );
    }
    if (!isValidShowcaseButtonUrl(url)) {
      throw new CivitaiShowcaseValidationError(
        'Button link must start with "/" (a Civitai path) or a valid https:// URL.'
      );
    }
    out.button = { label, url };
  }

  const hiddenOn = Number(raw?.hiddenOn ?? 0);
  if (
    hiddenOn === CIVITAI_SHOWCASE_HIDDEN_ON.HIDE_COM ||
    hiddenOn === CIVITAI_SHOWCASE_HIDDEN_ON.HIDE_RED
  ) {
    out.hiddenOn = hiddenOn;
  }

  return out;
}

function normalizeSectionsList(rawList: CivitaiShowcaseSection[]): CivitaiShowcaseSection[] {
  if (!Array.isArray(rawList)) {
    throw new CivitaiShowcaseValidationError('Sections must be an array.');
  }
  if (rawList.length > LIMITS.maxSections) {
    throw new CivitaiShowcaseValidationError(
      `Civitai allows at most ${LIMITS.maxSections} custom showcase sections.`
    );
  }
  const seenIds = new Set<string>();
  const out: CivitaiShowcaseSection[] = [];
  for (const raw of rawList) {
    const normalized = normalizeSection(raw);
    if (seenIds.has(normalized.id)) {
      throw new CivitaiShowcaseValidationError(`Duplicate section ID "${normalized.id}".`);
    }
    seenIds.add(normalized.id);
    out.push(normalized);
  }
  return out;
}

/** Loads published Civitai images tracked locally in Couchy drafts/posts for easy selection. */
function readPublishedCivitaiImagesCatalog(): CivitaiShowcaseCatalogItem[] {
  const seen = new Set<number>();
  const items: CivitaiShowcaseCatalogItem[] = [];

  try {
    const draftRows = db
      .prepare(
        `SELECT
           di.civitai_image_id AS civitaiImageId,
           di.local_image_id AS localImageId,
           d.title AS postTitle,
           d.civitai_post_id AS postId,
           img.filename AS filename,
           img.content_hash AS contentHash
         FROM civitai_post_draft_images di
         JOIN civitai_post_drafts d ON d.id = di.draft_id
         LEFT JOIN images img ON img.id = di.local_image_id
         WHERE d.status = 'published' AND di.civitai_image_id IS NOT NULL
         ORDER BY d.published_at DESC, di.id DESC
         LIMIT 200`
      )
      .all() as Array<{
      civitaiImageId: number;
      localImageId: number | null;
      postTitle: string | null;
      postId: number | null;
      filename: string | null;
      contentHash: string | null;
    }>;

    for (const row of draftRows) {
      const id = Number(row.civitaiImageId);
      if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
      seen.add(id);
      const hashParam = row.contentHash ? `?h=${row.contentHash.slice(0, 12)}` : '';
      items.push({
        entityType: 'Image',
        entityId: id,
        title: row.postTitle?.trim() || row.filename?.trim() || `Image #${id}`,
        subtitle: row.postId ? `Post #${row.postId} · Image #${id}` : `Image #${id}`,
        thumbnailUrl: row.localImageId ? `/api/images/${row.localImageId}/thumbnail${hashParam}` : null,
        url: `https://civitai.com/images/${id}`,
      });
    }
  } catch {
    // Draft image table may be empty or unavailable on fresh installs
  }

  return items;
}

/** Builds a picker catalog of the user's own Models, Published Articles, and Published Images. */
async function buildOwnerItemCatalog(): Promise<CivitaiShowcaseStateResponse['itemCatalog']> {
  const [modelsRes, articlesRes] = await Promise.all([
    getCivitaiUploadedModelsPerformance({ forceRefresh: false }).catch(() => null),
    listMyCivitaiArticles().catch(() => null),
  ]);

  const modelItems: CivitaiShowcaseCatalogItem[] = (modelsRes?.items ?? [])
    .map((m): CivitaiShowcaseCatalogItem | null => {
      const id = Number(m.civitaiId);
      if (!Number.isInteger(id) || id <= 0) return null;
      return {
        entityType: 'Model',
        entityId: id,
        title: m.name,
        subtitle: `${m.type}${m.linkedCharacter ? ` · ${m.linkedCharacter.name}` : ''} · #${id}`,
        thumbnailUrl: m.previewUrl || null,
        url: m.civitaiUrl || `https://civitai.com/models/${id}`,
      };
    })
    .filter((item): item is CivitaiShowcaseCatalogItem => item !== null);

  const articleItems: CivitaiShowcaseCatalogItem[] = (articlesRes?.items ?? [])
    .filter((a) => a.status === 'Published')
    .map((a) => ({
      entityType: 'Article' as const,
      entityId: a.id,
      title: a.title,
      subtitle: `Published · #${a.id}`,
      thumbnailUrl: a.coverImageUrl || null,
      url: a.url || `https://civitai.com/articles/${a.id}`,
    }));

  const imageItems = readPublishedCivitaiImagesCatalog();

  return {
    Model: modelItems,
    Article: articleItems,
    Image: imageItems,
  };
}

function parseProfileSectionsSettings(raw: unknown): CivitaiProfileSectionSetting[] {
  if (!Array.isArray(raw)) return [];
  const out: CivitaiProfileSectionSetting[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const key = typeof rec.key === 'string' ? rec.key.trim() : '';
    if (!key) continue;
    const entry: CivitaiProfileSectionSetting = {
      key,
      enabled: Boolean(rec.enabled),
    };
    if (rec.width === 'full' || rec.width === 'half') entry.width = rec.width;
    if (Array.isArray(rec.folderIds)) {
      entry.folderIds = rec.folderIds
        .map((n) => Number(n))
        .filter((n) => Number.isInteger(n) && n > 0);
    }
    out.push(entry);
  }
  return out;
}

function parseClassicShowcaseItems(raw: unknown): CivitaiShowcaseClassicItem[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => {
      if (!item || typeof item !== 'object') return null;
      const rec = item as Record<string, unknown>;
      const entityType = typeof rec.entityType === 'string' ? rec.entityType : '';
      const entityId = Number(rec.entityId);
      if (!entityType || !Number.isInteger(entityId) || entityId <= 0) return null;
      return { entityType, entityId };
    })
    .filter((x): x is CivitaiShowcaseClassicItem => x !== null);
}

/**
 * Fetches live Civitai profile Showcase Sections, profile section placement settings,
 * classic showcase items, and Couchy's local catalog of owned Models/Articles/Images.
 */
export async function getCivitaiShowcaseState(): Promise<CivitaiShowcaseStateResponse> {
  const apiKey = getApiKeyOrThrow();
  const profile = await getCivitaiUserProfile({ forceRefresh: false });
  if (!profile.userId || !profile.username) {
    throw new CivitaiShowcaseValidationError(
      'Could not resolve your Civitai account. Check your API key in Settings.',
      400
    );
  }

  const trpc = new CivitaiTrpcClient(apiKey, { timeoutMs: 15_000 });
  const [rawUserProfile, itemCatalog] = await Promise.all([
    trpc.query<Record<string, any>>('userProfile.get', { username: profile.username }),
    buildOwnerItemCatalog(),
  ]);

  const rawProfile = rawUserProfile?.profile ?? {};
  const rawSections = Array.isArray(rawProfile.showcaseSections) ? rawProfile.showcaseSections : [];
  const sections: CivitaiShowcaseSection[] = [];
  for (const s of rawSections) {
    try {
      sections.push(normalizeSection(s));
    } catch {
      // Skip any unrecognized section returned by Civitai
    }
  }

  return {
    userId: profile.userId,
    username: profile.username,
    profileUrl: `https://civitai.com/user/${encodeURIComponent(profile.username)}`,
    sections,
    profileSectionsSettings: parseProfileSectionsSettings(rawProfile.profileSectionsSettings),
    classicShowcaseItems: parseClassicShowcaseItems(rawProfile.showcaseItems),
    itemCatalog,
    limits: { ...LIMITS },
  };
}

/**
 * Merges custom `custom:<id>` keys into `profileSectionsSettings` so new sections appear on
 * the creator's Civitai profile and deleted sections are pruned while preserving system sections.
 */
function reconcileProfileSectionSettings(
  baseSettings: CivitaiProfileSectionSetting[],
  sections: CivitaiShowcaseSection[]
): CivitaiProfileSectionSetting[] {
  const validCustomKeys = new Set(sections.map((s) => `custom:${s.id}`));
  const filtered = baseSettings.filter(
    (entry) =>
      entry.key !== 'holiday' &&
      (!entry.key.startsWith('custom:') || validCustomKeys.has(entry.key))
  );
  const presentKeys = new Set(filtered.map((entry) => entry.key));

  // Append any newly created custom showcase section near the top (after showcase if present)
  const missingCustom: CivitaiProfileSectionSetting[] = [];
  for (const s of sections) {
    const key = `custom:${s.id}`;
    if (!presentKeys.has(key)) {
      missingCustom.push({ key, enabled: true });
    }
  }

  if (missingCustom.length === 0) return filtered;
  const showcaseIdx = filtered.findIndex((e) => e.key === 'showcase');
  if (showcaseIdx >= 0) {
    return [
      ...filtered.slice(0, showcaseIdx + 1),
      ...missingCustom,
      ...filtered.slice(showcaseIdx + 1),
    ];
  }
  return [...missingCustom, ...filtered];
}

/**
 * Persists custom Showcase Sections via `userProfile.setShowcaseSections` and updates
 * `profileSectionsSettings` via `userProfile.update` so placement/visibility stays in sync.
 */
export async function saveCivitaiShowcaseSections(
  payload: SaveCivitaiShowcaseSectionsRequest
): Promise<CivitaiShowcaseStateResponse> {
  const apiKey = getApiKeyOrThrow();
  const sections = normalizeSectionsList(payload.sections);
  const current = await getCivitaiShowcaseState();
  const trpc = new CivitaiTrpcClient(apiKey, { timeoutMs: 15_000 });

  // 1. Save custom showcase sections first so Civitai accepts new `custom:<id>` placement keys
  await trpc.mutate('userProfile.setShowcaseSections', { sections });

  // 2. Sync placement & enabled flags in `profileSectionsSettings`
  const baseSettings = Array.isArray(payload.profileSectionsSettings)
    ? payload.profileSectionsSettings
    : current.profileSectionsSettings;
  const nextSettings = reconcileProfileSectionSettings(baseSettings, sections);

  if (nextSettings.length > 0) {
    try {
      await trpc.mutate('userProfile.update', {
        userId: current.userId,
        profileSectionsSettings: nextSettings,
      });
    } catch (err: unknown) {
      // If placement update fails on a minor flag, sections themselves are already saved
      if (err instanceof CivitaiTrpcError && err.status >= 400 && err.status < 500) {
        throw err;
      }
    }
  }

  return getCivitaiShowcaseState();
}

/**
 * Quick-adds a single owned Model, Published Article, or Published Image to an existing
 * custom Showcase Section, a newly created custom section, or the classic Showcase block.
 */
export async function addItemToCivitaiShowcase(
  payload: AddItemToCivitaiShowcaseRequest
): Promise<AddItemToCivitaiShowcaseResponse> {
  const apiKey = getApiKeyOrThrow();
  const entityType = payload.entityType;
  const entityId = Number(payload.entityId);
  if (!VALID_TYPES.has(entityType) || !Number.isInteger(entityId) || entityId <= 0) {
    throw new CivitaiShowcaseValidationError('Valid entityType and positive numeric entityId are required.');
  }

  const sectionId = String(payload.sectionId || '').trim();
  if (!sectionId) {
    throw new CivitaiShowcaseValidationError('Target sectionId is required.');
  }

  const trpc = new CivitaiTrpcClient(apiKey, { timeoutMs: 15_000 });

  // Classic Profile Showcase block (`showcaseItems`)
  if (sectionId === '__classic__') {
    const before = await getCivitaiShowcaseState();
    const alreadyInClassic = before.classicShowcaseItems.some(
      (it) => it.entityType === entityType && it.entityId === entityId
    );
    if (!alreadyInClassic) {
      await trpc.mutate('userProfile.addEntityToShowcase', { entityType, entityId });
    }
    const state = await getCivitaiShowcaseState();
    return {
      added: !alreadyInClassic,
      sectionId: '__classic__',
      sectionTitle: 'Profile Showcase',
      state,
    };
  }

  // Create a brand-new custom section and add this item immediately
  if (sectionId === '__new__') {
    const title = String(payload.newSectionTitle || '').trim();
    if (!title || title.length > LIMITS.maxTitleLength) {
      throw new CivitaiShowcaseValidationError(
        `New section title must be 1–${LIMITS.maxTitleLength} characters.`
      );
    }
    const current = await getCivitaiShowcaseState();
    if (current.sections.length >= LIMITS.maxSections) {
      throw new CivitaiShowcaseValidationError(
        `You already have the maximum of ${LIMITS.maxSections} showcase sections.`
      );
    }
    const newId = `sec_${crypto.randomBytes(5).toString('hex')}`;
    const nextSections: CivitaiShowcaseSection[] = [
      ...current.sections,
      { id: newId, type: entityType, title, items: [entityId] },
    ];
    const state = await saveCivitaiShowcaseSections({
      sections: nextSections,
      profileSectionsSettings: current.profileSectionsSettings,
    });
    return {
      added: true,
      sectionId: newId,
      sectionTitle: title,
      state,
    };
  }

  // Add to an existing custom Showcase Section
  const res = await trpc.mutate<{ added?: boolean; sections?: CivitaiShowcaseSection[] }>(
    'userProfile.addToShowcaseSection',
    { sectionId, entityType, entityId }
  );
  const state = await getCivitaiShowcaseState();
  const matched = state.sections.find((s) => s.id === sectionId);
  return {
    added: Boolean(res?.added ?? true),
    sectionId,
    sectionTitle: matched?.title || sectionId,
    state,
  };
}
