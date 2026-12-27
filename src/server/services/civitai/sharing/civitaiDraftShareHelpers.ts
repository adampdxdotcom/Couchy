import { probeCivitaiWebDomain } from '../core/civitaiHttpAndParse.ts';
import { CIVITAI_MAX_POST_IMAGES } from './civitaiShareStackEligibility.ts';
import type { CivitaiMcpClientDeps } from '../core/civitaiMcpClient.ts';
import {
  CivitaiPostPublishValidationError,
  publishOrScheduleCivitaiPost,
  validatePostScheduleTimestamp,
  type CivitaiPostPublishDeps,
} from './civitaiPostPublishService.ts';
import type {
  CivitaiDomain,
  CivitaiDraftRecord,
  CivitaiModelVersionCandidate,
  CivitaiPostPublishMode,
  CivitaiShareDraftRequest,
  CivitaiShareStackItem,
} from '../../../../shared/apiTypes.ts';
import { getErrorMessage } from '../../../../shared/errorUtils.ts';

export type CivitaiDraftShareDeps = CivitaiMcpClientDeps & CivitaiPostPublishDeps;

export interface PublishIntent {
  publishMode: CivitaiPostPublishMode;
  scheduledAt: string | null;
}

export class CivitaiShareValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CivitaiShareValidationError';
  }
}

/** Resolves whether the Civitai post should link to civitai.com or civitai.red. */
export async function resolveDraftDomain(params: {
  explicitDomain?: CivitaiDomain;
  recommendedDomain: CivitaiDomain;
  candidateModelVersions: CivitaiModelVersionCandidate[];
  modelVersionId: number | null;
  skipNetworkProbe: boolean;
}): Promise<CivitaiDomain> {
  const resolvedDomain: CivitaiDomain =
    params.explicitDomain === 'civitai.red' || params.explicitDomain === 'civitai.com'
      ? params.explicitDomain
      : params.recommendedDomain;

  if (!params.explicitDomain && resolvedDomain === 'civitai.com' && !params.skipNetworkProbe) {
    const candidatesToProbe = params.modelVersionId
      ? params.candidateModelVersions.filter((c) => c.modelVersionId === params.modelVersionId)
      : params.candidateModelVersions;
    for (const cand of candidatesToProbe) {
      if (cand.domain === 'civitai.red') {
        return 'civitai.red';
      }
      if (cand.civitaiId) {
        const probed = await probeCivitaiWebDomain(cand.civitaiId, 'civitai.com');
        if (probed === 'civitai.red') {
          return 'civitai.red';
        }
      }
    }
  }
  return resolvedDomain;
}

/** Deduplicates and trims a list of Civitai post tags. */
export function normalizeTagList(rawTags?: string[]): string[] {
  if (!Array.isArray(rawTags)) return [];
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const raw of rawTags) {
    const trimmed = String(raw).trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      clean.push(trimmed);
    }
  }
  return clean;
}

/** Validates requested stack image IDs while preserving Poster-first server eligibility ordering. */
export function resolveSelectedStackItems(
  eligibleItems: CivitaiShareStackItem[],
  requestedIds?: number[]
): CivitaiShareStackItem[] {
  if (!Array.isArray(requestedIds)) {
    return eligibleItems;
  }

  const eligibleIdSet = new Set(eligibleItems.map((i) => i.imageId));
  const wantedIds = new Set<number>();
  for (const rawId of requestedIds) {
    const id = Number(rawId);
    if (!Number.isInteger(id) || id <= 0) continue;
    if (!eligibleIdSet.has(id)) {
      throw new CivitaiShareValidationError(
        `Stack image #${id} is not eligible to share on Civitai.`
      );
    }
    wantedIds.add(id);
  }

  // Always preserve Poster-first, step-order sequence from server eligibility
  const selected = eligibleItems.filter((item) => wantedIds.has(item.imageId));
  if (selected.length === 0) {
    throw new CivitaiShareValidationError('Select at least 1 eligible stack image to upload.');
  }
  if (selected.length > CIVITAI_MAX_POST_IMAGES) {
    throw new CivitaiShareValidationError(
      `Civitai posts allow up to ${CIVITAI_MAX_POST_IMAGES} images (${selected.length} selected).`
    );
  }
  return selected;
}

/** Validates and normalizes draft / publish / schedule intent before any upload begins. */
export function resolvePublishIntent(request: CivitaiShareDraftRequest): PublishIntent {
  const publishMode: CivitaiPostPublishMode =
    request.publishMode === 'publish'
      ? 'publish'
      : request.publishMode === 'schedule'
      ? 'schedule'
      : 'draft';

  if (publishMode === 'schedule') {
    try {
      return {
        publishMode,
        scheduledAt: validatePostScheduleTimestamp(request.scheduledAt),
      };
    } catch (err: unknown) {
      if (err instanceof CivitaiPostPublishValidationError) {
        throw new CivitaiShareValidationError(getErrorMessage(err));
      }
      throw err;
    }
  }

  return { publishMode, scheduledAt: null };
}

/**
 * Transitions a freshly saved draft post to Published or Scheduled when requested.
 * Never throws after upload — if scanning or `post.update` fails, keeps the saved draft intact.
 */
export async function finalizeDraftPublishState(params: {
  postId: number;
  domain: CivitaiDomain;
  publishMode: CivitaiPostPublishMode;
  scheduledAt: string | null;
  fallbackDraft: CivitaiDraftRecord;
  deps?: CivitaiDraftShareDeps;
}): Promise<{
  publishMode: CivitaiPostPublishMode;
  draft: CivitaiDraftRecord;
  publishedUrl: string | null;
  scheduledAt: string | null;
  publishFailed?: boolean;
  publishWarning?: string;
}> {
  if (params.publishMode === 'draft') {
    return {
      publishMode: 'draft',
      draft: params.fallbackDraft,
      publishedUrl: null,
      scheduledAt: null,
    };
  }

  try {
    const published = await publishOrScheduleCivitaiPost({
      postId: params.postId,
      action: params.publishMode,
      scheduledAt: params.scheduledAt,
      domain: params.domain,
      deps: params.deps,
    });
    return {
      publishMode: params.publishMode,
      draft: published.draft ?? params.fallbackDraft,
      publishedUrl: published.publishedUrl,
      scheduledAt: published.scheduledAt,
    };
  } catch (err: unknown) {
    return {
      publishMode: 'draft',
      draft: params.fallbackDraft,
      publishedUrl: null,
      scheduledAt: null,
      publishFailed: true,
      publishWarning: getErrorMessage(
        err,
        'Your image was saved as a private Civitai draft, but publishing could not be completed automatically.'
      ),
    };
  }
}
