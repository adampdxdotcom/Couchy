import { CivitaiTrpcClient, type CivitaiTrpcClientDeps } from './civitaiTrpcClient.ts';
import type { CivitaiDomain } from '../../../../shared/apiTypes.ts';

/**
 * Merges `images` arrays from two `post.getEdit` responses (`civitai.red` + `civitai.com`),
 * deduplicating by numeric image ID and preserving Civitai's carousel `index` order.
 */
export function mergeRawPostImages(primaryPost: any, secondaryPost: any): any {
  const primaryImgs: any[] = Array.isArray(primaryPost?.images) ? primaryPost.images : [];
  const secondaryImgs: any[] = Array.isArray(secondaryPost?.images) ? secondaryPost.images : [];
  if (secondaryImgs.length === 0) return primaryPost;

  const byId = new Map<number, { img: any; order: number }>();
  let order = 0;

  for (const img of primaryImgs) {
    const id = Number(img?.id || 0);
    if (id > 0 && !byId.has(id)) {
      byId.set(id, { img, order: order++ });
    }
  }
  for (const img of secondaryImgs) {
    const id = Number(img?.id || 0);
    if (id > 0 && !byId.has(id)) {
      byId.set(id, { img, order: order++ });
    }
  }

  const merged = Array.from(byId.values())
    .sort((a, b) => {
      const idxA = typeof a.img?.index === 'number' && Number.isFinite(a.img.index) ? a.img.index : null;
      const idxB = typeof b.img?.index === 'number' && Number.isFinite(b.img.index) ? b.img.index : null;
      if (idxA !== null && idxB !== null && idxA !== idxB) return idxA - idxB;
      return a.order - b.order;
    })
    .map((entry) => entry.img);

  return { ...primaryPost, images: merged };
}

/**
 * Always queries `post.getEdit` on BOTH `civitai.red` and `civitai.com` in parallel and merges
 * every unique image so editing never hides mature or SFW frames due to domain filtering.
 */
export async function fetchCivitaiPostEditUnfiltered(
  apiKey: string,
  postId: number,
  deps?: CivitaiTrpcClientDeps
): Promise<{ rawPost: any; trpc: CivitaiTrpcClient } | null> {
  const primaryDomain: CivitaiDomain = deps?.domain ?? 'civitai.red';
  const secondaryDomain: CivitaiDomain =
    primaryDomain === 'civitai.red' ? 'civitai.com' : 'civitai.red';

  const primaryTrpc = new CivitaiTrpcClient(apiKey, { ...deps, domain: primaryDomain });
  const secondaryTrpc = new CivitaiTrpcClient(apiKey, { ...deps, domain: secondaryDomain });

  const [primaryRes, secondaryRes] = await Promise.allSettled([
    primaryTrpc.query<any>('post.getEdit', { id: postId }),
    secondaryTrpc.query<any>('post.getEdit', { id: postId }),
  ]);

  const primaryPost = primaryRes.status === 'fulfilled' && primaryRes.value?.id ? primaryRes.value : null;
  const secondaryPost =
    secondaryRes.status === 'fulfilled' && secondaryRes.value?.id ? secondaryRes.value : null;

  if (primaryPost && secondaryPost) {
    return {
      rawPost: mergeRawPostImages(primaryPost, secondaryPost),
      trpc: primaryTrpc,
    };
  }
  if (primaryPost) {
    return { rawPost: primaryPost, trpc: primaryTrpc };
  }
  if (secondaryPost) {
    return { rawPost: secondaryPost, trpc: secondaryTrpc };
  }

  // Re-throw the primary error if both domains threw (e.g. auth / network error)
  if (primaryRes.status === 'rejected') throw primaryRes.reason;
  if (secondaryRes.status === 'rejected') throw secondaryRes.reason;
  return null;
}

/**
 * Fetches `model.getById` with automatic fallback between `civitai.com` and `civitai.red`
 * so `.red`-only models can also be opened and edited seamlessly.
 */
export async function fetchCivitaiModelByIdWithDomainFallback(
  apiKey: string,
  modelId: number,
  deps?: CivitaiTrpcClientDeps
): Promise<{ rawModel: any; trpc: CivitaiTrpcClient } | null> {
  const primaryDomain: CivitaiDomain = deps?.domain ?? 'civitai.com';
  const fallbackDomain: CivitaiDomain =
    primaryDomain === 'civitai.red' ? 'civitai.com' : 'civitai.red';

  const primaryTrpc = new CivitaiTrpcClient(apiKey, { ...deps, domain: primaryDomain });
  let primaryErr: unknown = null;
  try {
    const rawModel = await primaryTrpc.query<any>('model.getById', { id: modelId });
    if (rawModel && rawModel.id) {
      return { rawModel, trpc: primaryTrpc };
    }
  } catch (err) {
    primaryErr = err;
  }

  const fallbackTrpc = new CivitaiTrpcClient(apiKey, { ...deps, domain: fallbackDomain });
  try {
    const fallbackModel = await fallbackTrpc.query<any>('model.getById', { id: modelId });
    if (fallbackModel && fallbackModel.id) {
      return { rawModel: fallbackModel, trpc: fallbackTrpc };
    }
  } catch (err) {
    if (primaryErr) throw primaryErr;
    throw err;
  }

  if (primaryErr) throw primaryErr;
  return null;
}
