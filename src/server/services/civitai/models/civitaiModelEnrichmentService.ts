import fs from 'fs';
import { db } from '../../../db.ts';
import { appConfig } from '../../../config.ts';
import { resolveHuggingFaceModelDetails } from '../../huggingFaceMetadataService.ts';
import {
  buildCivitaiUrl,
  fetchCivitaiJsonWithFallback,
  fetchCivitaiParentModelWithDomain,
  getCivitaiHeaders,
  normalizeCivitaiData,
  parseIdsFromCivitaiUrl,
  probeCivitaiWebDomain,
  resolveCivitaiDomain,
  type CivitaiDomain,
  type CivitaiNormalizedMeta,
} from '../core/civitaiHttpAndParse.ts';
import { fetchModelCommentsViaMcp, type ListCommentsFn } from '../core/civitaiCommentsService.ts';
import {
  extractCivitaiCreatorUsername,
  extractCivitaiModelStats,
  parseCivitaiLinkInput,
} from './civitaiModelStatsHelper.ts';
import { resolveCivitaiModelLiveStatus } from '../sharing/civitaiAutoShareService.ts';
import {
  cacheModelPreviewImages,
  type StoredPreviewImageEntry,
} from './civitaiModelPreviewCache.ts';
import { invalidateInstalledModelsCache } from './civitaiInstalledModelMatcher.ts';
import {
  applyCivitaiEnrichmentToModel,
  computeFileSha256Stream,
} from './civitaiModelEnrichmentDb.ts';
import type { CivitaiModelStatsSummary } from '../../../../shared/apiTypes.ts';

// Re-export split preview cache, matcher index, and DB enrichment helpers for stable imports
export {
  cacheModelPreviewImages,
  getModelsPreviewDir,
  resolveSafeModelPreviewPath,
  type StoredPreviewImageEntry,
} from './civitaiModelPreviewCache.ts';
export {
  annotateInstalledFileOptions,
  annotateInstalledSearchResults,
  findInstalledModelMatch,
  getVisibleInstalledModelBuckets,
  invalidateInstalledModelsCache,
  loadInstalledModelsForMatching,
  normalizeModelStem,
  type IndexedInstalledModel,
  type InstalledModelRecord,
} from './civitaiInstalledModelMatcher.ts';
export {
  applyCivitaiEnrichmentToModel,
  computeFileSha256Stream,
  propagateModelLinkToCharacters,
} from './civitaiModelEnrichmentDb.ts';

function getCachedCivitaiAccountUsername(): string | null {
  try {
    const row = db
      .prepare(`SELECT value FROM app_settings WHERE key = 'civitai_account_username'`)
      .get() as { value: string } | undefined;
    return row?.value?.trim() || null;
  } catch {
    return null;
  }
}

export interface FetchAndEnrichModelResult {
  provider: 'civitai' | 'huggingface';
  hfRepoId: string | null;
  meta: CivitaiNormalizedMeta;
  cachedPreviews: StoredPreviewImageEntry[];
  filledTriggerWord: boolean;
  filledDefaultStrength: boolean;
  stats: CivitaiModelStatsSummary | null;
  creatorUsername: string | null;
  isOwnUpload: boolean;
}

/** Resolves a Civitai version/model pair via hash lookup, stored version ID, or parent model ID. */
async function resolveCivitaiVersionAndModel(params: {
  hashesToTry: string[];
  storedVersionId: string | null;
  fallbackModelLookupId: string | null;
  initialDomain: CivitaiDomain;
  headers: Record<string, string>;
  fetchOpts?: { fetchFn?: typeof fetch; bypassCache?: boolean };
}): Promise<{ versionObj: any; modelObj: any; detectedDomain: CivitaiDomain }> {
  let detectedDomain = params.initialDomain;
  let versionObj: any = null;
  let modelObj: any = null;

  // 1. Prefer exact SHA-256 / AutoV2 hash lookup when not explicitly linking by URL/ID
  for (const h of params.hashesToTry) {
    const found = await fetchCivitaiJsonWithFallback(
      `/api/v1/model-versions/by-hash/${encodeURIComponent(h.trim())}`,
      params.headers,
      detectedDomain,
      9000,
      params.fetchOpts
    );
    if (found?.data) {
      versionObj = found.data;
      if (found.domain === 'civitai.red') detectedDomain = 'civitai.red';
      break;
    }
  }

  // 2. Explicit or stored Civitai Version ID lookup
  if (!versionObj && params.storedVersionId) {
    const foundVer = await fetchCivitaiJsonWithFallback(
      `/api/v1/model-versions/${encodeURIComponent(String(params.storedVersionId))}`,
      params.headers,
      detectedDomain,
      8000,
      params.fetchOpts
    );
    if (foundVer?.data) {
      versionObj = foundVer.data;
      if (foundVer.domain === 'civitai.red') detectedDomain = 'civitai.red';
    }
  }

  // 3. Fallback to parent Model ID lookup (e.g. user pasted a bare numeric Model ID)
  if (!versionObj && params.fallbackModelLookupId) {
    const parentRes = await fetchCivitaiParentModelWithDomain(
      params.fallbackModelLookupId,
      params.headers,
      detectedDomain,
      params.fetchOpts
    );
    modelObj = parentRes.model;
    if (parentRes.domain === 'civitai.red') detectedDomain = 'civitai.red';
    if (modelObj?.modelVersions?.length) {
      versionObj = modelObj.modelVersions[0];
    }
  }

  return { versionObj, modelObj, detectedDomain };
}

/** Attempts Hugging Face metadata fallback when Civitai lookup finds no matching version. */
async function tryHuggingFaceEnrichmentFallback(
  row: any,
  sha256: string | null
): Promise<FetchAndEnrichModelResult | null> {
  const hfMeta = await resolveHuggingFaceModelDetails({
    filename: row.filename,
    name: row.name,
    sha256,
    hfRepoId: row.hf_repo_id,
    downloadUrl: row.download_url,
  });
  if (!hfMeta) return null;

  const normalizedHf: CivitaiNormalizedMeta = {
    civitaiId: null,
    civitaiVersionId: null,
    civitaiUrl: null,
    baseModel: hfMeta.baseModel,
    trainedWords: [],
    recommendedWeight: null,
    civitaiDescription: hfMeta.description,
    previewImages: hfMeta.previewImages,
  };
  const cacheKey = `m${row.id}_hf_${row.autov2_hash || 'v'}`;
  const cachedPreviews = await cacheModelPreviewImages(cacheKey, normalizedHf.previewImages);
  const { filledTriggerWord, filledDefaultStrength } = applyCivitaiEnrichmentToModel(
    row.id,
    normalizedHf,
    cachedPreviews,
    { hfRepoId: hfMeta.hfRepoId, downloadUrl: hfMeta.downloadUrl }
  );
  return {
    provider: 'huggingface',
    hfRepoId: hfMeta.hfRepoId,
    meta: normalizedHf,
    cachedPreviews,
    filledTriggerWord,
    filledDefaultStrength,
    stats: null,
    creatorUsername: null,
    isOwnUpload: false,
  };
}

/**
 * Resolves metadata for an existing model row (Base Model or LoRA):
 * 1) Civitai via SHA-256 / AutoV2 hash lookup (with fallback to stored IDs, detecting .red vs .com).
 * 2) Hugging Face fallback via stored repo ID or API search + LFS SHA-256 / filename verification.
 */
export async function fetchAndEnrichModelFromCivitai(
  modelId: number,
  options?: {
    allowHuggingFaceFallback?: boolean;
    explicitLinkInput?: string;
    explicitVersionId?: string;
    explicitModelId?: string;
    explicitDomain?: CivitaiDomain;
    ownUsername?: string | null;
    syncComments?: boolean;
    fetchFn?: typeof fetch;
    listCommentsFn?: ListCommentsFn;
  }
): Promise<FetchAndEnrichModelResult> {
  const isExplicitLink = Boolean(
    options?.explicitLinkInput?.trim() ||
      options?.explicitVersionId?.trim() ||
      options?.explicitModelId?.trim()
  );
  const allowHfFallback = !isExplicitLink && options?.allowHuggingFaceFallback !== false;
  const row = db.prepare('SELECT * FROM models WHERE id = ?').get(modelId) as any;
  if (!row) {
    const err: any = new Error('Model not found');
    err.statusCode = 404;
    throw err;
  }

  let sha256: string | null = row.sha256_hash || null;
  let autov2: string | null = row.autov2_hash || null;

  if (!isExplicitLink && !sha256 && row.file_path && fs.existsSync(row.file_path)) {
    try {
      const computed = await computeFileSha256Stream(row.file_path);
      sha256 = computed.sha256;
      autov2 = computed.autov2;
      db.prepare('UPDATE models SET sha256_hash = ?, autov2_hash = ? WHERE id = ?').run(
        sha256,
        autov2,
        row.id
      );
      invalidateInstalledModelsCache();
    } catch {
      // continue to fallback IDs if local file hash fails
    }
  }

  const parsedExplicit = options?.explicitLinkInput
    ? parseCivitaiLinkInput(options.explicitLinkInput)
    : null;
  const parsedFromUrl = parseIdsFromCivitaiUrl(row.civitai_url || row.download_url);

  const explicitVerId = options?.explicitVersionId?.trim() || parsedExplicit?.versionId || null;
  const explicitModId = options?.explicitModelId?.trim() || parsedExplicit?.modelId || null;
  const storedCivitaiId = explicitModId || row.civitai_id || parsedFromUrl.modelId;
  const storedVersionId = explicitVerId || row.civitai_version_id || parsedFromUrl.versionId;
  const initialDomain: CivitaiDomain =
    options?.explicitDomain || parsedExplicit?.domain || parsedFromUrl.domain || 'civitai.com';

  const headers = getCivitaiHeaders();
  const fetchOpts = options?.fetchFn ? { fetchFn: options.fetchFn, bypassCache: true } : undefined;
  const hashesToTry = isExplicitLink
    ? []
    : [sha256, autov2].filter((h): h is string => Boolean(h && h.trim()));
  const fallbackModelLookupId =
    storedCivitaiId || (parsedExplicit?.isBareNumeric ? parsedExplicit.versionId : null);

  let { versionObj, modelObj, detectedDomain } = await resolveCivitaiVersionAndModel({
    hashesToTry,
    storedVersionId,
    fallbackModelLookupId,
    initialDomain,
    headers,
    fetchOpts,
  });

  if (!versionObj) {
    if (allowHfFallback) {
      const hfResult = await tryHuggingFaceEnrichmentFallback(row, sha256);
      if (hfResult) return hfResult;
    }

    const err: any = new Error(
      isExplicitLink
        ? 'Could not find a Civitai model or version matching that URL / Version ID.'
        : hashesToTry.length > 0 || allowHfFallback
        ? 'No matching model found on Civitai or Hugging Face for this file.'
        : 'Cannot look up model on Civitai: no local file hash or Civitai ID available.'
    );
    err.statusCode = 404;
    throw err;
  }

  const resolvedParentId = versionObj.modelId || fallbackModelLookupId;
  if (!modelObj && resolvedParentId) {
    const parentRes = await fetchCivitaiParentModelWithDomain(
      resolvedParentId,
      headers,
      detectedDomain,
      fetchOpts
    );
    modelObj = parentRes.model;
    if (parentRes.domain === 'civitai.red') detectedDomain = 'civitai.red';
  }
  if (!modelObj && versionObj.model) {
    modelObj = { id: resolvedParentId, ...versionObj.model };
  }

  let finalDomain = resolveCivitaiDomain(modelObj, versionObj, detectedDomain);
  if (finalDomain === 'civitai.com' && resolvedParentId && !options?.fetchFn) {
    finalDomain = await probeCivitaiWebDomain(resolvedParentId, finalDomain);
  }

  const meta = normalizeCivitaiData(modelObj, versionObj, row.filename, finalDomain);
  const stats = extractCivitaiModelStats(modelObj, versionObj);
  const creatorUsername = extractCivitaiCreatorUsername(modelObj, versionObj);
  const accountUser = options?.ownUsername ?? getCachedCivitaiAccountUsername();
  const isOwnUpload = Boolean(
    creatorUsername &&
      accountUser &&
      creatorUsername.toLowerCase() === accountUser.toLowerCase()
  );

  const cacheKey = `m${row.id}_${meta.civitaiVersionId || row.autov2_hash || 'v'}`;
  const cachedPreviews = options?.fetchFn
    ? []
    : await cacheModelPreviewImages(cacheKey, meta.previewImages);
  const { filledTriggerWord, filledDefaultStrength } = applyCivitaiEnrichmentToModel(
    row.id,
    meta,
    cachedPreviews,
    {
      creatorUsername,
      isOwnUpload,
      stats,
      overwriteCivitaiLink: isExplicitLink,
      civitaiModelStatus: resolveCivitaiModelLiveStatus(modelObj, versionObj),
    }
  );

  // Fetch model comments via MCP if configured and either comments exist or user explicitly linked
  const canQueryComments = Boolean(options?.listCommentsFn || appConfig.civitaiApiKey?.trim());
  const shouldFetchComments =
    options?.syncComments !== false &&
    canQueryComments &&
    meta.civitaiId &&
    (stats.commentCount > 0 || isExplicitLink);
  if (shouldFetchComments && meta.civitaiId) {
    const numericModelId = Number(meta.civitaiId);
    if (Number.isInteger(numericModelId) && numericModelId > 0) {
      const commentRes = await fetchModelCommentsViaMcp({
        modelId: numericModelId,
        domain: finalDomain,
        apiKey: appConfig.civitaiApiKey,
        fetchFn: options?.fetchFn,
        listCommentsFn: options?.listCommentsFn,
      });
      if (commentRes.ok) {
        db.prepare(`UPDATE models SET civitai_comments_json = ? WHERE id = ?`).run(
          JSON.stringify(commentRes.comments),
          row.id
        );
      }
    }
  }

  return {
    provider: 'civitai',
    hfRepoId: row.hf_repo_id || null,
    meta,
    cachedPreviews,
    filledTriggerWord,
    filledDefaultStrength,
    stats,
    creatorUsername,
    isOwnUpload,
  };
}

/**
 * Scans all local `models` records that have Civitai URLs, IDs, or hashes,
 * detects whether each model belongs on `civitai.red` vs `civitai.com`,
 * and heals broken or outdated `civitai_url` links in place.
 */
export async function healExistingCivitaiLinks(): Promise<{
  checked: number;
  healed: number;
  redCount: number;
}> {
  const rows = db
    .prepare(
      `SELECT id, filename, file_path, sha256_hash, autov2_hash, civitai_id, civitai_version_id, civitai_url, download_url
       FROM models
       WHERE civitai_url IS NOT NULL
          OR civitai_id IS NOT NULL
          OR civitai_version_id IS NOT NULL
          OR sha256_hash IS NOT NULL
          OR autov2_hash IS NOT NULL
          OR download_url LIKE '%civitai.%'`
    )
    .all() as any[];

  let checked = 0;
  let healed = 0;
  let redCount = 0;

  for (const row of rows) {
    checked++;
    const previousUrl = row.civitai_url || null;
    try {
      const { meta } = await fetchAndEnrichModelFromCivitai(row.id, {
        allowHuggingFaceFallback: false,
      });
      if (meta.civitaiUrl?.includes('civitai.red')) {
        redCount++;
      }
      if (meta.civitaiUrl && meta.civitaiUrl !== previousUrl) {
        healed++;
      }
    } catch {
      const parsed = parseIdsFromCivitaiUrl(row.civitai_url || row.download_url);
      const mId = row.civitai_id || parsed.modelId;
      const vId = row.civitai_version_id || parsed.versionId;
      if (mId) {
        const probedDomain = await probeCivitaiWebDomain(mId, parsed.domain || 'civitai.com');
        const nextUrl = buildCivitaiUrl(mId, vId, probedDomain);
        if (probedDomain === 'civitai.red') redCount++;
        if (nextUrl && nextUrl !== previousUrl) {
          db.prepare(
            `UPDATE models
             SET civitai_id = COALESCE(?, civitai_id),
                 civitai_version_id = COALESCE(?, civitai_version_id),
                 civitai_url = ?
             WHERE id = ?`
          ).run(String(mId), vId ? String(vId) : null, nextUrl, row.id);
          invalidateInstalledModelsCache();
          healed++;
        }
      }
    }
  }

  return { checked, healed, redCount };
}

let initialHealTriggered = false;
export function triggerBackgroundCivitaiLinkHealOnce(): void {
  if (initialHealTriggered) return;
  initialHealTriggered = true;
  setImmediate(() => {
    healExistingCivitaiLinks().catch(() => {
      // background heal is best-effort
    });
  });
}
