import { getCivitaiHeaders, type CivitaiDomain } from './civitaiHttpAndParse.ts';
import type { CivitaiPostImageStats } from '../../../shared/apiTypes.ts';
import { isAbortError } from '../../../shared/errorUtils.ts';

const REQUEST_TIMEOUT_MS = 9000;
export const MAX_FEED_PAGES = 2;
const PAGE_LIMIT = 100;

export interface RawFeedImage {
  id: number;
  postId: number;
  domain: CivitaiDomain;
  url: string | null;
  createdAt: string | null;
  index: number | null;
  baseModel: string | null;
  modelVersionIds: number[];
  heartCount: number;
  likeCount: number;
  laughCount: number;
  cryCount: number;
  commentCount: number;
}

export interface GroupedAccountPost {
  postId: number;
  domain: CivitaiDomain;
  primaryImageId: number | null;
  publishedUrl: string;
  thumbnailUrl: string | null;
  imageCount: number;
  baseModel: string | null;
  modelVersionIds: number[];
  reactionCount: number;
  heartCount: number;
  likeCount: number;
  laughCount: number;
  cryCount: number;
  restCommentCount: number;
  postCreatedAt: string | null;
  postImages: CivitaiPostImageStats[];
}

export function parseSqliteUtcMs(raw: string | null | undefined): number {
  if (!raw || !String(raw).trim()) return 0;
  const s = String(raw).trim();
  const normalized = s.includes('T') ? (s.endsWith('Z') ? s : `${s}Z`) : `${s.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : 0;
}

export function toSafeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function safeParseJsonArray<T>(raw: unknown): T[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

/** Fetches up to `maxPages` of a creator's newest images on a given Civitai domain. */
export async function fetchCreatorImagesForDomain(
  username: string,
  domain: CivitaiDomain,
  fetchFn: typeof fetch,
  maxPages = MAX_FEED_PAGES
): Promise<{ items: RawFeedImage[]; status: string }> {
  const headers = getCivitaiHeaders();
  const collected: RawFeedImage[] = [];
  let status = 'ok';
  let nextUrl: string | null =
    `https://${domain}/api/v1/images?username=${encodeURIComponent(username)}&sort=Newest&nsfw=X&limit=${PAGE_LIMIT}`;

  for (let page = 0; page < maxPages && nextUrl; page++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const res = await fetchFn(nextUrl, { headers, signal: controller.signal });
      clearTimeout(timer);
      status = String(res.status);
      if (!res.ok) break;

      const data = (await res.json()) as { items?: any[]; metadata?: { nextPage?: string } };
      const items = Array.isArray(data?.items) ? data.items : [];
      if (items.length === 0) break;

      for (const item of items) {
        const id = Number(item?.id || 0);
        const postId = Number(item?.postId || 0);
        if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(postId) || postId <= 0) {
          continue;
        }
        const stats = item?.stats || {};
        const rawVersionIds: unknown[] = Array.isArray(item?.modelVersionIds)
          ? item.modelVersionIds
          : [];
        const modelVersionIds: number[] = Array.from(
          new Set<number>(
            rawVersionIds
              .map((v) => Number(v))
              .filter((v) => Number.isInteger(v) && v > 0)
          )
        );
        const baseModel =
          typeof item?.baseModel === 'string' && item.baseModel.trim()
            ? item.baseModel.trim()
            : null;
        collected.push({
          id,
          postId,
          domain,
          url: toSafeHttpUrl(item?.url),
          createdAt: typeof item?.createdAt === 'string' ? item.createdAt : null,
          index: typeof item?.index === 'number' ? item.index : null,
          baseModel,
          modelVersionIds,
          heartCount: Math.max(0, Number(stats.heartCount || 0)),
          likeCount: Math.max(0, Number(stats.likeCount || 0)),
          laughCount: Math.max(0, Number(stats.laughCount || 0)),
          cryCount: Math.max(0, Number(stats.cryCount || 0)),
          commentCount: Math.max(0, Number(stats.commentCount || 0)),
        });
      }

      const rawNext = data?.metadata?.nextPage;
      const safeNext = toSafeHttpUrl(rawNext);
      nextUrl = safeNext && safeNext.includes(domain) ? safeNext : null;
    } catch (err: unknown) {
      clearTimeout(timer);
      status = isAbortError(err) ? 'timeout' : 'err';
      break;
    }
  }

  return { items: collected, status };
}

/** Merges `.com` and `.red` creator feeds by image ID and aggregates image stats by `postId`. */
export function groupCreatorImagesByPost(
  comItems: RawFeedImage[],
  redItems: RawFeedImage[]
): GroupedAccountPost[] {
  const byImageId = new Map<number, RawFeedImage>();

  const upsertImage = (img: RawFeedImage) => {
    const existing = byImageId.get(img.id);
    if (!existing) {
      byImageId.set(img.id, img);
      return;
    }
    const mergedVersionIds = Array.from(
      new Set([...existing.modelVersionIds, ...img.modelVersionIds])
    );
    byImageId.set(img.id, {
      ...existing,
      url: existing.url || img.url,
      createdAt: existing.createdAt || img.createdAt,
      baseModel: existing.baseModel || img.baseModel,
      modelVersionIds: mergedVersionIds,
      heartCount: Math.max(existing.heartCount, img.heartCount),
      likeCount: Math.max(existing.likeCount, img.likeCount),
      laughCount: Math.max(existing.laughCount, img.laughCount),
      cryCount: Math.max(existing.cryCount, img.cryCount),
      commentCount: Math.max(existing.commentCount, img.commentCount),
    });
  };

  comItems.forEach(upsertImage);
  redItems.forEach(upsertImage);

  const byPostId = new Map<number, RawFeedImage[]>();
  for (const img of byImageId.values()) {
    const list = byPostId.get(img.postId);
    if (list) list.push(img);
    else byPostId.set(img.postId, [img]);
  }

  const posts: GroupedAccountPost[] = [];
  for (const [postId, imgs] of byPostId.entries()) {
    imgs.sort((a, b) => {
      if (a.index !== null && b.index !== null && a.index !== b.index) return a.index - b.index;
      return a.id - b.id;
    });

    const domain: CivitaiDomain = imgs.some((i) => i.domain === 'civitai.com')
      ? 'civitai.com'
      : 'civitai.red';

    let heartCount = 0;
    let likeCount = 0;
    let laughCount = 0;
    let cryCount = 0;
    let restCommentCount = 0;
    let earliestCreatedAt: string | null = null;
    let baseModel: string | null = null;
    const versionIdSet = new Set<number>();

    const postImages: CivitaiPostImageStats[] = imgs.map((img, idx) => {
      heartCount += img.heartCount;
      likeCount += img.likeCount;
      laughCount += img.laughCount;
      cryCount += img.cryCount;
      restCommentCount += img.commentCount;
      if (!baseModel && img.baseModel) baseModel = img.baseModel;
      img.modelVersionIds.forEach((vid) => versionIdSet.add(vid));
      if (img.createdAt && (!earliestCreatedAt || img.createdAt < earliestCreatedAt)) {
        earliestCreatedAt = img.createdAt;
      }
      return {
        civitaiImageId: img.id,
        index: img.index ?? idx,
        localImageId: null,
        url: `https://${domain}/images/${img.id}`,
        heartCount: img.heartCount,
        likeCount: img.likeCount,
        laughCount: img.laughCount,
        cryCount: img.cryCount,
        commentCount: img.commentCount,
      };
    });

    const primary = imgs[0];
    const primaryImageId = primary?.id ?? null;
    const publishedUrl =
      imgs.length === 1 && primaryImageId
        ? `https://${domain}/images/${primaryImageId}`
        : `https://${domain}/posts/${postId}`;

    posts.push({
      postId,
      domain,
      primaryImageId,
      publishedUrl,
      thumbnailUrl: primary?.url ?? null,
      imageCount: imgs.length,
      baseModel,
      modelVersionIds: Array.from(versionIdSet).sort((a, b) => a - b),
      reactionCount: heartCount + likeCount + laughCount + cryCount,
      heartCount,
      likeCount,
      laughCount,
      cryCount,
      restCommentCount,
      postCreatedAt: earliestCreatedAt,
      postImages,
    });
  }

  posts.sort((a, b) => {
    const msA = parseSqliteUtcMs(a.postCreatedAt);
    const msB = parseSqliteUtcMs(b.postCreatedAt);
    if (msA !== msB) return msB - msA;
    return b.postId - a.postId;
  });

  return posts;
}
