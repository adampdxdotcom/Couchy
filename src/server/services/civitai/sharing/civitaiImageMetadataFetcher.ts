import {
  fetchCivitaiJsonWithFallback,
  getCivitaiHeaders,
  isBaseModelResourceType,
  isLoraResourceType,
  parseCivitaiShareUrl,
  type CivitaiDomain,
  type ParsedCivitaiShareUrl,
} from '../core/civitaiHttpAndParse.ts';
import { normalizeModelStem } from '../models/civitaiModelEnrichmentService.ts';
import { resolveClosestAspectRatio } from '../../../../shared/utils.ts';

export interface LoraCandidate {
  versionId: string | null;
  name: string;
  hash: string | null;
  weight: number;
}

export interface BaseModelCandidate {
  versionId: string | null;
  name: string;
  hash: string | null;
}

export interface CivitaiImageFetchedMetadata {
  parsed: ParsedCivitaiShareUrl;
  activeDomain: CivitaiDomain;
  targetImageId: number;
  restItem: any;
  trpcGenData: any;
  meta: Record<string, any>;
  sourceBaseModel: string | null;
  rawPrompt: string;
  negativePrompt: string;
  aspectRatio: string | null;
  loraCandidates: LoraCandidate[];
  baseCandidates: BaseModelCandidate[];
}

/** Clamps a LoRA weight into [-10, 10] rounded to two decimal places. */
export function clampWeight(val: unknown, fallback = 1.0): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(-10.0, Math.min(10.0, Number(n.toFixed(2))));
}

/** Removes inline `<lora:...>` syntax and cleans stray comma separators from prompts. */
export function stripLoraTagsFromPrompt(rawPrompt: string): string {
  return rawPrompt
    .replace(/<lora:[^>]+>/gi, '')
    .replace(/\s*,\s*,+/g, ', ')
    .replace(/^[,\s]+|[,\s]+$/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

/**
 * Queries Civitai REST + tRPC endpoints for an `/images/:id` or `/posts/:id` URL and
 * returns extracted prompt, dimensions, and normalized LoRA/Base Model candidates.
 */
export async function fetchCivitaiImageMetadata(
  rawUrl: string
): Promise<CivitaiImageFetchedMetadata> {
  const parsed = parseCivitaiShareUrl(rawUrl);
  if (!parsed) {
    throw new Error('Please paste a valid Civitai image or post URL.');
  }

  const headers = getCivitaiHeaders();
  let activeDomain: CivitaiDomain = parsed.domain;
  let restItem: any = null;

  // 1. Query Civitai REST /api/v1/images (with .com <-> .red fallback)
  const restEndpoint =
    parsed.kind === 'post'
      ? `/api/v1/images?postId=${parsed.id}&nsfw=X&limit=1`
      : `/api/v1/images?imageId=${parsed.id}&nsfw=X&limit=1`;

  const restRes = await fetchCivitaiJsonWithFallback(restEndpoint, headers, activeDomain, 10_000);
  if (restRes?.data) {
    activeDomain = restRes.domain;
    const items = Array.isArray(restRes.data?.items) ? restRes.data.items : [];
    if (parsed.kind === 'image') {
      restItem = items.find((it: any) => Number(it?.id) === parsed.id) || null;
    } else {
      restItem = items[0] || null;
    }
  }

  const targetImageId = Number(restItem?.id || (parsed.kind === 'image' ? parsed.id : 0));

  // 2. Supplement with tRPC image.getGenerationData (Civitai's internal generator data endpoint)
  let trpcGenData: any = null;
  if (targetImageId > 0) {
    const trpcInput = encodeURIComponent(JSON.stringify({ json: { id: targetImageId } }));
    const trpcRes = await fetchCivitaiJsonWithFallback(
      `/api/trpc/image.getGenerationData?input=${trpcInput}`,
      headers,
      activeDomain,
      10_000
    );
    if (trpcRes?.data?.result?.data?.json) {
      activeDomain = trpcRes.domain;
      trpcGenData = trpcRes.data.result.data.json;
    }
  }

  if (!restItem && !trpcGenData) {
    throw new Error('Could not retrieve that image from Civitai.');
  }

  const meta =
    (trpcGenData?.meta && typeof trpcGenData.meta === 'object'
      ? { ...(restItem?.meta || {}), ...trpcGenData.meta }
      : restItem?.meta) || {};

  const width = Number(restItem?.width || 0);
  const height = Number(restItem?.height || 0);
  const aspectRatio = width > 0 && height > 0 ? resolveClosestAspectRatio(width, height) : null;

  const rawPrompt = typeof meta?.prompt === 'string' ? meta.prompt : '';
  const negativePrompt =
    typeof meta?.negativePrompt === 'string' ? meta.negativePrompt.trim() : '';

  const loraCandidates: LoraCandidate[] = [];
  const seenLoraKeys = new Set<string>();
  const pushLoraCandidate = (cand: LoraCandidate) => {
    const key = cand.versionId
      ? `v:${cand.versionId}`
      : cand.hash
      ? `h:${cand.hash.toLowerCase()}`
      : `n:${normalizeModelStem(cand.name)}`;
    if (!key || key === 'n:' || seenLoraKeys.has(key)) return;
    seenLoraKeys.add(key);
    loraCandidates.push(cand);
  };

  const baseCandidates: BaseModelCandidate[] = [];
  const seenBaseKeys = new Set<string>();
  const pushBaseCandidate = (cand: BaseModelCandidate) => {
    if (!cand.versionId && !cand.name && !cand.hash) return;
    const key = cand.versionId
      ? `v:${cand.versionId}`
      : cand.hash
      ? `h:${cand.hash.toLowerCase()}`
      : `n:${normalizeModelStem(cand.name)}`;
    if (!key || key === 'n:' || seenBaseKeys.has(key)) return;
    seenBaseKeys.add(key);
    baseCandidates.push(cand);
  };

  const resourceLists = [
    Array.isArray(trpcGenData?.resources) ? trpcGenData.resources : [],
    Array.isArray(meta?.civitaiResources) ? meta.civitaiResources : [],
    Array.isArray(meta?.resources) ? meta.resources : [],
  ];

  for (const list of resourceLists) {
    for (const r of list) {
      if (!r || typeof r !== 'object') continue;
      const rType = r.modelType ?? r.type;
      const vId =
        r.versionId || r.modelVersionId ? String(r.versionId || r.modelVersionId).trim() : null;
      const rName = String(r.modelName || r.name || r.versionName || '').trim();
      const rHash = typeof r.hash === 'string' ? r.hash.trim() : null;

      if (isLoraResourceType(rType)) {
        pushLoraCandidate({
          versionId: vId,
          name: rName || (vId ? `LoRA #${vId}` : 'Unknown LoRA'),
          hash: rHash,
          weight: clampWeight(r.strength ?? r.weight, 1.0),
        });
      } else if (isBaseModelResourceType(rType)) {
        pushBaseCandidate({
          versionId: vId,
          name: rName,
          hash: rHash,
        });
      }
    }
  }

  // Parse inline <lora:name:weight> tags from prompt
  if (rawPrompt) {
    const tagRegex = /<lora:([^:>]+)(?::([^:>]+))?(?::[^>]+)?>/gi;
    let match: RegExpExecArray | null;
    while ((match = tagRegex.exec(rawPrompt)) !== null) {
      const tokenName = match[1].trim();
      const weightVal = match[2] !== undefined ? clampWeight(match[2], 1.0) : 1.0;
      const loraHash =
        meta?.hashes && typeof meta.hashes === 'object'
          ? meta.hashes[`lora:${tokenName}`] || null
          : null;
      pushLoraCandidate({
        versionId: null,
        name: tokenName,
        hash: typeof loraHash === 'string' ? loraHash : null,
        weight: weightVal,
      });
    }
  }

  // Parse meta.hashes (e.g. "lora:foo": "abc123", "Model": "def456")
  if (meta?.hashes && typeof meta.hashes === 'object') {
    for (const [key, val] of Object.entries(meta.hashes)) {
      if (typeof val !== 'string' || !val.trim()) continue;
      if (key.toLowerCase().startsWith('lora:')) {
        pushLoraCandidate({
          versionId: null,
          name: key.slice(5).trim(),
          hash: val.trim(),
          weight: 1.0,
        });
      } else if (key.toLowerCase() === 'model') {
        pushBaseCandidate({
          versionId: null,
          name: typeof meta?.Model === 'string' ? meta.Model.trim() : '',
          hash: val.trim(),
        });
      }
    }
  }

  if (baseCandidates.length === 0 && typeof meta?.Model === 'string' && meta.Model.trim()) {
    pushBaseCandidate({ versionId: null, name: meta.Model.trim(), hash: null });
  }

  const sourceBaseModel =
    (typeof restItem?.baseModel === 'string' && restItem.baseModel.trim()) ||
    (typeof trpcGenData?.baseModel === 'string' && trpcGenData.baseModel.trim()) ||
    null;

  return {
    parsed,
    activeDomain,
    targetImageId,
    restItem,
    trpcGenData,
    meta,
    sourceBaseModel,
    rawPrompt,
    negativePrompt,
    aspectRatio,
    loraCandidates,
    baseCandidates,
  };
}
