import { parseHuggingFaceRepoAndFile } from './huggingFaceMetadataService.ts';
import {
  extractCivitaiVersions,
  fetchCivitaiJsonWithFallback,
  fetchCivitaiParentModelWithDomain,
  getCivitaiHeaders,
  parseCivitaiShareUrl,
  probeCivitaiWebDomain,
  resolveCivitaiDomain,
  type CivitaiDomain,
} from './civitai/core/civitaiHttpAndParse.ts';
import { annotateInstalledSearchResults } from './civitai/models/civitaiModelEnrichmentService.ts';
import { resolveCivitaiImageModelsForDownloader } from './civitai/sharing/civitaiImageShareService.ts';
import {
  resolveDirectModelUrl,
  searchHuggingFaceModels,
} from './modelSearchDirectAndHf.ts';
import type { ExternalModelSearchResult } from '../../shared/types.ts';

export type { ExternalModelSearchResult };
export { resolveDirectModelUrl, searchHuggingFaceModels };

/**
 * Searches Civitai REST API (.com and .red) for models by query or SHA-256/AutoV2 hash.
 */
export async function searchCivitaiModels(
  query: string,
  typeFilter?: string
): Promise<ExternalModelSearchResult[]> {
  const trimmed = query.trim();

  // If user pasted a Civitai URL (.com or .red) directly into search, resolve it
  if (/^https?:\/\/(www\.)?civitai\.(com|red)\//i.test(trimmed)) {
    const resolved = await resolveDirectModelUrl(trimmed);
    return [resolved];
  }

  const headers = getCivitaiHeaders();

  // If query looks like a hash (10 to 64 hex chars), try hash lookup endpoint across .com and .red
  if (/^[a-fA-F0-9]{10,64}$/.test(trimmed)) {
    try {
      const hashLookup = await fetchCivitaiJsonWithFallback(
        `/api/v1/model-versions/by-hash/${encodeURIComponent(trimmed)}`,
        headers,
        'civitai.com',
        9000
      );
      if (hashLookup?.data) {
        const ver = hashLookup.data;
        let detectedDomain: CivitaiDomain = hashLookup.domain;
        let parentModel: any = null;

        if (ver.modelId) {
          const parentRes = await fetchCivitaiParentModelWithDomain(
            ver.modelId,
            headers,
            detectedDomain
          );
          parentModel = parentRes.model;
          if (parentRes.domain === 'civitai.red') {
            detectedDomain = 'civitai.red';
          }
        }

        const resolvedModelId = parentModel?.id || ver.modelId;
        let finalDomain = resolveCivitaiDomain(parentModel, ver, detectedDomain);
        if (finalDomain === 'civitai.com' && resolvedModelId) {
          finalDomain = await probeCivitaiWebDomain(resolvedModelId, finalDomain);
        }

        const rawType = String(parentModel?.type || ver.model?.type || 'LORA');
        const availableVersions = extractCivitaiVersions(
          parentModel,
          ver,
          rawType,
          finalDomain
        );
        const activeVersion =
          availableVersions.find((v) => v.versionId === String(ver.id)) ||
          availableVersions[0];

        if (activeVersion) {
          const excerpt =
            activeVersion.civitaiDescription?.slice(0, 220) ||
            `Matched exact model hash ${trimmed}`;

          return annotateInstalledSearchResults([
            {
              provider: 'civitai',
              id: String(resolvedModelId || ver.id),
              versionId: activeVersion.versionId,
              civitaiUrl: activeVersion.civitaiUrl,
              name: parentModel?.name || ver.model?.name || activeVersion.filename,
              modelType: activeVersion.modelType,
              suggestedSubfolder: activeVersion.suggestedSubfolder,
              suggestedLoraCategory: activeVersion.suggestedLoraCategory ?? null,
              subfolderHint: activeVersion.subfolderHint || null,
              versionName: activeVersion.versionName,
              baseModel: activeVersion.baseModel,
              trainedWords: activeVersion.trainedWords,
              recommendedWeight: activeVersion.recommendedWeight,
              previewImageUrl: activeVersion.previewImageUrl,
              previewImages: activeVersion.previewImages,
              civitaiDescription: activeVersion.civitaiDescription,
              filename: activeVersion.filename,
              fileSize: activeVersion.fileSize,
              sha256Hash: activeVersion.sha256Hash,
              downloadUrl: activeVersion.downloadUrl,
              creator:
                parentModel?.creator?.username ||
                ver.model?.creator?.username ||
                'Civitai Creator',
              description: excerpt,
              availableFiles: activeVersion.availableFiles,
              totalRepoFilesCount: activeVersion.availableFiles.length,
              availableVersions,
              earlyAccessEndsAt: activeVersion.earlyAccessEndsAt,
              isEarlyAccessActive: activeVersion.isEarlyAccessActive,
              availability: activeVersion.availability,
              earlyAccessConfig: activeVersion.earlyAccessConfig,
            },
          ]);
        }
      }
    } catch {
      // fall through to keyword search
    }
  }

  const params = new URLSearchParams();
  params.set('limit', '12');
  if (trimmed) params.set('query', trimmed);
  if (typeFilter === 'checkpoint') params.set('types', 'Checkpoint');
  else if (typeFilter === 'lora') {
    params.append('types', 'LORA');
    params.append('types', 'LoCon');
    params.append('types', 'DoRA');
  } else if (typeFilter === 'controlnet') params.set('types', 'Controlnet');
  else if (typeFilter === 'vae') params.set('types', 'VAE');
  else if (typeFilter === 'upscaler') params.set('types', 'Upscaler');
  else if (typeFilter === 'embedding') params.set('types', 'TextualInversion');

  const searchPath = `/api/v1/models?${params.toString()}`;
  const searchRes = await fetchCivitaiJsonWithFallback(searchPath, headers, 'civitai.com', 9000);
  if (!searchRes) {
    throw new Error('Civitai API search failed on both civitai.com and civitai.red');
  }

  let items: any[] = Array.isArray(searchRes.data?.items) ? searchRes.data.items : [];
  let searchDomain: CivitaiDomain = searchRes.domain;

  // If .com returned 0 items for a specific query, also check .red in case the model is only indexed on .red
  if (items.length === 0 && trimmed && searchDomain === 'civitai.com') {
    const redFallback = await fetchCivitaiJsonWithFallback(searchPath, headers, 'civitai.red', 7000);
    if (redFallback?.data?.items?.length) {
      items = redFallback.data.items;
      searchDomain = 'civitai.red';
    }
  }

  const results: ExternalModelSearchResult[] = [];

  for (const item of items) {
    const latestVer = (item.modelVersions || [])[0];
    if (!latestVer) continue;
    const itemDomain = resolveCivitaiDomain(item, latestVer, searchDomain);
    const rawType = String(item.type || 'LORA');
    const availableVersions = extractCivitaiVersions(item, latestVer, rawType, itemDomain);
    const activeVersion = availableVersions[0];
    if (!activeVersion) continue;

    results.push({
      provider: 'civitai',
      id: String(item.id),
      versionId: activeVersion.versionId,
      civitaiUrl: activeVersion.civitaiUrl,
      name: item.name,
      modelType: activeVersion.modelType,
      suggestedSubfolder: activeVersion.suggestedSubfolder,
      suggestedLoraCategory: activeVersion.suggestedLoraCategory ?? null,
      subfolderHint: activeVersion.subfolderHint || null,
      versionName: activeVersion.versionName,
      baseModel: activeVersion.baseModel,
      trainedWords: activeVersion.trainedWords,
      recommendedWeight: activeVersion.recommendedWeight,
      previewImageUrl: activeVersion.previewImageUrl,
      previewImages: activeVersion.previewImages,
      civitaiDescription: activeVersion.civitaiDescription,
      filename: activeVersion.filename,
      fileSize: activeVersion.fileSize,
      sha256Hash: activeVersion.sha256Hash,
      downloadUrl: activeVersion.downloadUrl,
      creator: item.creator?.username || 'Unknown',
      description:
        activeVersion.civitaiDescription?.slice(0, 220) ||
        String(item.description || '').replace(/<[^>]+>/g, '').slice(0, 220),
      availableFiles: activeVersion.availableFiles,
      totalRepoFilesCount: activeVersion.availableFiles.length,
      availableVersions,
      earlyAccessEndsAt: activeVersion.earlyAccessEndsAt,
      isEarlyAccessActive: activeVersion.isEarlyAccessActive,
      availability: activeVersion.availability,
      earlyAccessConfig: activeVersion.earlyAccessConfig,
    });
  }

  return annotateInstalledSearchResults(results);
}

/**
 * Unified smart model search that automatically routes URLs, Hugging Face owner/repo IDs,
 * SHA-256/AutoV2 hashes, and general keyword queries across Civitai and Hugging Face.
 */
export async function smartSearchModels(
  query: string,
  typeFilter?: string
): Promise<ExternalModelSearchResult[]> {
  const trimmed = query.trim();

  // 1. Direct URL (Civitai, Hugging Face, or direct weight file URL)
  if (/^https?:\/\//i.test(trimmed)) {
    const resolved = await resolveDirectModelUrl(trimmed);
    return [resolved];
  }

  // 2. Hugging Face owner/repo identifier
  const hfRepo = parseHuggingFaceRepoAndFile(trimmed);
  if (hfRepo) {
    const resolved = await resolveDirectModelUrl(trimmed);
    return [resolved];
  }

  // 3. SHA-256 or AutoV2 hash (10 to 64 hex chars) -> Check Civitai hash endpoint first
  if (/^[a-fA-F0-9]{10,64}$/.test(trimmed)) {
    const civitaiHashMatches = await searchCivitaiModels(trimmed, typeFilter);
    if (civitaiHashMatches.length > 0) {
      return civitaiHashMatches;
    }
  }

  // 4. Keyword search across Civitai and Hugging Face in parallel
  const shouldQueryCivitai = typeFilter !== 'clip';
  const [civitaiRes, hfRes] = await Promise.allSettled([
    shouldQueryCivitai ? searchCivitaiModels(trimmed, typeFilter) : Promise.resolve([]),
    searchHuggingFaceModels(trimmed, typeFilter),
  ]);

  const combined: ExternalModelSearchResult[] = [];
  if (civitaiRes.status === 'fulfilled') {
    combined.push(...civitaiRes.value);
  }
  if (hfRes.status === 'fulfilled') {
    combined.push(...hfRes.value);
  }

  if (
    combined.length === 0 &&
    civitaiRes.status === 'rejected' &&
    hfRes.status === 'rejected'
  ) {
    throw new Error(
      civitaiRes.reason?.message || hfRes.reason?.message || 'External model search failed'
    );
  }

  return combined;
}

/**
 * Wrapper around `smartSearchModels` that handles Civitai image/post share URLs (Krea 2 only)
 * and returns optional status notices alongside resolved cards.
 */
export async function smartSearchModelsWithNotice(
  query: string,
  typeFilter?: string
): Promise<{ items: ExternalModelSearchResult[]; notice: string | null }> {
  const trimmed = query.trim();
  if (parseCivitaiShareUrl(trimmed)) {
    return resolveCivitaiImageModelsForDownloader(trimmed, typeFilter);
  }
  const items = await smartSearchModels(query, typeFilter);
  return { items, notice: null };
}
