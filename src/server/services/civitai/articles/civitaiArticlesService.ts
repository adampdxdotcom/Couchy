import { db } from '../../../db.ts';
import { appConfig } from '../../../config.ts';
import { resolveImageDiskPath } from '../../scannerService.ts';
import { prepareCivitaiImagePayload } from '../sharing/civitaiImagePayload.ts';
import {
  CivitaiMcpClient,
  CivitaiPayloadTooLargeError,
  type CivitaiMcpClientDeps,
} from '../core/civitaiMcpClient.ts';
import { CivitaiTrpcClient, type CivitaiTrpcClientDeps } from '../core/civitaiTrpcClient.ts';
import { resolveAuthenticatedCivitaiUsername } from '../models/civitaiCreatorModelsService.ts';
import type {
  CivitaiArticleAttachment,
  CivitaiArticleCoverImage,
  CivitaiArticleDetail,
  CivitaiArticleStats,
  CivitaiArticleStatus,
  CivitaiArticleSummary,
  CivitaiArticleUploadImageResponse,
  CivitaiArticleUpsertRequest,
  CivitaiArticleUpsertResponse,
  CivitaiArticlesListResponse,
} from '../../../../shared/civitaiArticleTypes.ts';
import {
  prepareArticleHtmlForEditor,
  restorePreservedBlocks,
} from './civitaiArticleHtmlPreservation.ts';

export {
  prepareArticleHtmlForEditor,
  restorePreservedBlocks,
  sanitizeArticleHtml,
} from './civitaiArticleHtmlPreservation.ts';

const CIVITAI_IMAGE_CDN_BASE = 'https://image.civitai.com/xG1nkqKTMzGDvpLrqFT7WA';

export interface CivitaiArticlesServiceDeps extends CivitaiTrpcClientDeps {
  apiKey?: string;
  mcpDeps?: CivitaiMcpClientDeps;
  whoAmIFn?: () => Promise<{ username: string | null }>;
}

export class CivitaiArticleValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CivitaiArticleValidationError';
  }
}

function normalizeAttachments(rawAttachments: unknown): CivitaiArticleAttachment[] {
  if (!Array.isArray(rawAttachments)) return [];
  const out: CivitaiArticleAttachment[] = [];
  for (const item of rawAttachments) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const url = String(obj.url || '').trim();
    const name = String(obj.name || '').trim();
    if (!url || !name) continue;
    // Allow plain storage keys or safe https URLs only
    if (url.includes(':') && !/^https:\/\//i.test(url)) continue;
    const sizeKB = Number(obj.sizeKB ?? 0);
    const idNum = Number(obj.id);
    out.push({
      ...(Number.isInteger(idNum) && idNum > 0 ? { id: idNum } : {}),
      url,
      name,
      sizeKB: Number.isFinite(sizeKB) && sizeKB >= 0 ? sizeKB : 0,
    });
  }
  return out;
}

function buildCivitaiCdnImageUrl(raw: string | null | undefined, width?: number): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^https?:\/\//i.test(s)) return s;
  const suffix = width ? `width=${width}` : 'original=true';
  return `${CIVITAI_IMAGE_CDN_BASE}/${encodeURIComponent(s)}/${suffix}`;
}

function extractArticleStats(raw: any): CivitaiArticleStats {
  const s = raw?.stats || {};
  const likes = Math.max(0, Number(s.likeCountAllTime ?? s.likeCount ?? 0));
  const hearts = Math.max(0, Number(s.heartCountAllTime ?? s.heartCount ?? 0));
  const laughs = Math.max(0, Number(s.laughCountAllTime ?? s.laughCount ?? 0));
  const cries = Math.max(0, Number(s.cryCountAllTime ?? s.cryCount ?? 0));
  return {
    viewCount: Math.max(0, Number(s.viewCountAllTime ?? s.viewCount ?? 0)),
    reactionCount: likes + hearts + laughs + cries,
    commentCount: Math.max(0, Number(s.commentCountAllTime ?? s.commentCount ?? 0)),
    collectedCount: Math.max(0, Number(s.collectedCountAllTime ?? s.collectedCount ?? s.favoriteCount ?? 0)),
    tippedAmountCount: Math.max(0, Number(s.tippedAmountCountAllTime ?? s.tippedAmountCount ?? 0)),
  };
}

function normalizeArticleStatus(raw: any): CivitaiArticleStatus {
  const statusStr = String(raw?.status || '').toLowerCase();
  if (statusStr === 'unpublished') return 'Unpublished';
  if (statusStr === 'published') return 'Published';
  if (statusStr === 'draft') return 'Draft';
  return raw?.publishedAt ? 'Published' : 'Draft';
}

function extractCoverImage(raw: any): CivitaiArticleCoverImage | null {
  const covObj = raw?.coverImage;
  const rawUrl =
    (typeof covObj?.url === 'string' && covObj.url.trim()) ||
    (typeof raw?.cover === 'string' && raw.cover.trim()) ||
    '';
  if (!rawUrl) return null;
  const isFullUrl = /^https?:\/\//i.test(rawUrl);
  return {
    url: buildCivitaiCdnImageUrl(rawUrl, 512) || rawUrl,
    uuid: isFullUrl ? null : rawUrl,
    width: Number.isFinite(Number(covObj?.width)) ? Number(covObj.width) : null,
    height: Number.isFinite(Number(covObj?.height)) ? Number(covObj.height) : null,
  };
}

function mapRawArticleSummary(raw: any, forceStatus?: CivitaiArticleStatus): CivitaiArticleSummary {
  const id = Number(raw.id);
  const status = forceStatus ?? normalizeArticleStatus(raw);
  const cover = extractCoverImage(raw);
  return {
    id,
    title: String(raw.title || `Article #${id}`),
    status,
    coverImageUrl: cover?.url ?? null,
    publishedAt: raw.publishedAt ? String(raw.publishedAt) : null,
    updatedAt: raw.updatedAt ? String(raw.updatedAt) : null,
    url: `https://civitai.com/articles/${id}`,
    editUrl: `https://civitai.com/articles/${id}/edit`,
    stats: extractArticleStats(raw),
  };
}

function normalizeTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of tags) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 20) break;
  }
  return out;
}

/**
 * Uploads a single local Couchy gallery image to Civitai's CDN via MCP `upload_image`
 * so it can be embedded inline in an article body or assigned as an article cover image.
 */
export async function uploadLocalGalleryImageToCivitai(
  localImageId: number,
  deps?: CivitaiArticlesServiceDeps
): Promise<CivitaiArticleUploadImageResponse> {
  if (!Number.isInteger(localImageId) || localImageId <= 0) {
    throw new CivitaiArticleValidationError('Valid local image ID is required.');
  }
  const apiKey = (deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  if (!apiKey) {
    throw new CivitaiArticleValidationError('CIVITAI_API_KEY is not configured.');
  }

  const imgRow = db
    .prepare(`SELECT id, relative_path, width, height FROM images WHERE id = ?`)
    .get(localImageId) as
    | { id: number; relative_path: string; width: number | null; height: number | null }
    | undefined;
  if (!imgRow) {
    throw new CivitaiArticleValidationError(`Gallery image #${localImageId} was not found.`);
  }

  const diskPath = resolveImageDiskPath(imgRow);
  const mcpClient = new CivitaiMcpClient(apiKey, {
    fetchFn: deps?.fetchFn,
    ...deps?.mcpDeps,
  });
  await mcpClient.initialize();
  await mcpClient.verifyAccountReady();

  let prepared = await prepareCivitaiImagePayload(
    imgRow.id,
    diskPath,
    Number(imgRow.width || 0),
    Number(imgRow.height || 0),
    'jpeg_exif'
  );

  let uploaded: { uuid: string; width?: number; height?: number };
  try {
    uploaded = await mcpClient.uploadImage({
      base64Data: prepared.base64Data,
      contentType: prepared.contentType,
    });
  } catch (err) {
    if (err instanceof CivitaiPayloadTooLargeError) {
      prepared = await prepareCivitaiImagePayload(
        imgRow.id,
        diskPath,
        Number(imgRow.width || 0),
        Number(imgRow.height || 0),
        'jpeg_exif'
      );
      uploaded = await mcpClient.uploadImage({
        base64Data: prepared.base64Data,
        contentType: prepared.contentType,
      });
    } else {
      throw err;
    }
  }

  const width = uploaded.width || prepared.width || 1024;
  const height = uploaded.height || prepared.height || 1024;
  return {
    ok: true,
    uuid: uploaded.uuid,
    url: buildCivitaiCdnImageUrl(uploaded.uuid) || uploaded.uuid,
    width,
    height,
  };
}

const MAX_CHART_PNG_BYTES = 4 * 1024 * 1024;
const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/**
 * Validates and uploads a rendered Advisor chart PNG (base64 or PNG data URL) to Civitai's CDN
 * so it can be embedded directly inside a Civitai article body.
 */
export async function uploadChartPngToCivitai(
  rawBase64Png: string,
  deps?: CivitaiArticlesServiceDeps
): Promise<CivitaiArticleUploadImageResponse> {
  const trimmed = String(rawBase64Png || '').trim();
  if (!trimmed) {
    throw new CivitaiArticleValidationError('Chart PNG image payload is required.');
  }
  const stripped = trimmed.replace(/^data:image\/png;base64,/i, '').replace(/\s+/g, '');
  if (!stripped || !/^[A-Za-z0-9+/]+=*$/.test(stripped)) {
    throw new CivitaiArticleValidationError('Chart image must be valid base64-encoded PNG data.');
  }

  const bytes = Buffer.from(stripped, 'base64');
  if (bytes.length < 24 || bytes.length > MAX_CHART_PNG_BYTES) {
    throw new CivitaiArticleValidationError('Chart PNG must be between 24 bytes and 4 MB.');
  }
  for (let i = 0; i < PNG_MAGIC.length; i++) {
    if (bytes[i] !== PNG_MAGIC[i]) {
      throw new CivitaiArticleValidationError('Chart upload must be a valid PNG image.');
    }
  }

  const apiKey = (deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  if (!apiKey) {
    throw new CivitaiArticleValidationError('CIVITAI_API_KEY is not configured.');
  }

  // Extract PNG dimensions from the IHDR chunk (bytes 16..23) as a safe fallback
  const ihdrWidth = bytes.readUInt32BE(16) || 1200;
  const ihdrHeight = bytes.readUInt32BE(20) || 640;

  const mcpClient = new CivitaiMcpClient(apiKey, {
    fetchFn: deps?.fetchFn,
    ...deps?.mcpDeps,
  });
  await mcpClient.initialize();
  await mcpClient.verifyAccountReady();

  const uploaded = await mcpClient.uploadImage({
    base64Data: stripped,
    contentType: 'image/png',
  });

  return {
    ok: true,
    uuid: uploaded.uuid,
    url: buildCivitaiCdnImageUrl(uploaded.uuid) || uploaded.uuid,
    width: uploaded.width || ihdrWidth,
    height: uploaded.height || ihdrHeight,
  };
}

/**
 * Lists all Draft and Published Civitai articles authored by the authenticated user.
 */
export async function listMyCivitaiArticles(
  deps?: CivitaiArticlesServiceDeps
): Promise<CivitaiArticlesListResponse> {
  const apiKey = (deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  if (!apiKey) {
    return { hasCivitaiKey: false, username: null, items: [] };
  }

  const trpc = new CivitaiTrpcClient(apiKey, deps);
  const username = await resolveAuthenticatedCivitaiUsername({
    deps: { apiKey, fetchFn: deps?.fetchFn, whoAmIFn: deps?.whoAmIFn },
  }).catch(() => null);

  const [draftsRes, publishedRes] = await Promise.all([
    trpc
      .query<any>('article.getMyDraftArticles', { page: 1, limit: 50 })
      .catch(() => null),
    username
      ? trpc
          .query<any>('article.getInfinite', {
            username,
            limit: 50,
            sort: 'Newest',
            period: 'AllTime',
            browsingLevel: 31,
          })
          .catch(() => null)
      : Promise.resolve(null),
  ]);

  const byId = new Map<number, CivitaiArticleSummary>();
  const draftItems: any[] = Array.isArray(draftsRes?.items)
    ? draftsRes.items
    : Array.isArray(draftsRes)
    ? draftsRes
    : [];
  for (const raw of draftItems) {
    const id = Number(raw?.id);
    if (!Number.isInteger(id) || id <= 0) continue;
    byId.set(id, mapRawArticleSummary(raw, 'Draft'));
  }

  const pubItems: any[] = Array.isArray(publishedRes?.items)
    ? publishedRes.items
    : Array.isArray(publishedRes)
    ? publishedRes
    : [];
  for (const raw of pubItems) {
    const id = Number(raw?.id);
    if (!Number.isInteger(id) || id <= 0) continue;
    if (!byId.has(id)) {
      byId.set(id, mapRawArticleSummary(raw));
    }
  }

  const items = Array.from(byId.values()).sort((a, b) => {
    const aDraft = a.status !== 'Published' ? 0 : 1;
    const bDraft = b.status !== 'Published' ? 0 : 1;
    if (aDraft !== bDraft) return aDraft - bDraft;
    return b.id - a.id;
  });

  return { hasCivitaiKey: true, username, items };
}

/**
 * Fetches full editable details (including TipTap HTML body, tags, cover image, and stats)
 * for an existing Civitai article.
 */
export async function getCivitaiArticleDetail(
  articleId: number,
  deps?: CivitaiArticlesServiceDeps
): Promise<CivitaiArticleDetail> {
  if (!Number.isInteger(articleId) || articleId <= 0) {
    throw new CivitaiArticleValidationError('Valid Civitai article ID is required.');
  }
  const apiKey = (deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  if (!apiKey) {
    throw new CivitaiArticleValidationError('CIVITAI_API_KEY is not configured.');
  }

  const trpc = new CivitaiTrpcClient(apiKey, deps);
  const raw = await trpc.query<any>('article.getById', { id: articleId });
  if (!raw || !raw.id) {
    throw new CivitaiArticleValidationError(`Civitai article #${articleId} was not found.`);
  }

  const id = Number(raw.id);
  const tags: string[] = Array.isArray(raw.tags)
    ? raw.tags
        .map((t: any) => String(t?.name ?? t?.tag?.name ?? t ?? '').trim())
        .filter(Boolean)
    : [];

  const prepared = prepareArticleHtmlForEditor(typeof raw.content === 'string' ? raw.content : '');

  return {
    id,
    title: String(raw.title || ''),
    content: prepared.editorHtml,
    preservedBlocks: prepared.preservedBlocks,
    preservedBlockCount: prepared.preservedBlockCount,
    attachments: normalizeAttachments(raw.attachments),
    status: normalizeArticleStatus(raw),
    nsfw: Boolean(raw.nsfw || Number(raw.userNsfwLevel || raw.nsfwLevel || 0) >= 4),
    coverImage: extractCoverImage(raw),
    tags,
    publishedAt: raw.publishedAt ? String(raw.publishedAt) : null,
    url: `https://civitai.com/articles/${id}`,
    editUrl: `https://civitai.com/articles/${id}/edit`,
    stats: extractArticleStats(raw),
  };
}

/**
 * Creates a new Civitai article or updates an existing one via `article.upsert`.
 * Defaults to Draft unless explicitly requested as Published; never deletes articles.
 */
export async function upsertCivitaiArticle(
  raw: CivitaiArticleUpsertRequest,
  deps?: CivitaiArticlesServiceDeps
): Promise<CivitaiArticleUpsertResponse> {
  const apiKey = (deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  if (!apiKey) {
    throw new CivitaiArticleValidationError('CIVITAI_API_KEY is not configured.');
  }

  const title = String(raw.title || '').trim();
  const restoredContent = restorePreservedBlocks(raw.content, raw.preservedBlocks);
  if (!title) throw new CivitaiArticleValidationError('Article title is required.');
  if (title.length > 200) throw new CivitaiArticleValidationError('Article title must be 200 characters or fewer.');
  if (!restoredContent) throw new CivitaiArticleValidationError('Article body content is required.');
  if (restoredContent.length > 500_000) {
    throw new CivitaiArticleValidationError('Article body content exceeds the maximum allowed size.');
  }

  const existingId =
    raw.id !== undefined && raw.id !== null && Number.isInteger(Number(raw.id)) && Number(raw.id) > 0
      ? Number(raw.id)
      : null;
  const status: 'Draft' | 'Published' = raw.status === 'Published' ? 'Published' : 'Draft';
  const tags = normalizeTags(raw.tags);
  const attachments = normalizeAttachments(raw.attachments);

  // Resolve cover image: upload newly chosen local gallery image, or retain existing cover
  let coverImagePayload: Record<string, unknown> | undefined;
  let coverUuid: string | undefined;

  if (raw.coverImageId && Number.isInteger(Number(raw.coverImageId)) && Number(raw.coverImageId) > 0) {
    const uploaded = await uploadLocalGalleryImageToCivitai(Number(raw.coverImageId), deps);
    coverUuid = uploaded.uuid;
    coverImagePayload = {
      url: uploaded.uuid,
      width: uploaded.width,
      height: uploaded.height,
      type: 'image',
    };
  } else if (raw.existingCoverImage?.url) {
    const refUrl = String(raw.existingCoverImage.uuid || raw.existingCoverImage.url).trim();
    if (refUrl && (!refUrl.includes(':') || /^https:\/\//i.test(refUrl))) {
      coverUuid = refUrl;
      coverImagePayload = {
        url: refUrl,
        ...(raw.existingCoverImage.width ? { width: raw.existingCoverImage.width } : {}),
        ...(raw.existingCoverImage.height ? { height: raw.existingCoverImage.height } : {}),
        type: 'image',
      };
    }
  }

  const payload: Record<string, unknown> = {
    ...(existingId ? { id: existingId } : {}),
    title,
    content: restoredContent,
    tags: tags.map((name) => ({ name })),
    nsfw: Boolean(raw.nsfw),
    userNsfwLevel: raw.nsfw ? 4 : 1,
    status,
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(coverImagePayload ? { coverImage: coverImagePayload } : {}),
    ...(coverUuid ? { cover: coverUuid } : {}),
  };

  let superjsonMeta: Record<string, unknown> | undefined;
  if (status === 'Published') {
    const preservedPublishedDate =
      raw.publishedAt && !Number.isNaN(Date.parse(raw.publishedAt))
        ? new Date(raw.publishedAt).toISOString()
        : new Date().toISOString();
    payload.publishedAt = preservedPublishedDate;
    superjsonMeta = { values: { publishedAt: ['Date'] } };
  }

  const trpc = new CivitaiTrpcClient(apiKey, deps);
  const res = await trpc.mutate<{ id?: number }>('article.upsert', payload, superjsonMeta);
  const savedId = Number(res?.id ?? existingId);
  if (!Number.isInteger(savedId) || savedId <= 0) {
    throw new Error('Civitai article.upsert did not return a valid article ID.');
  }

  return {
    ok: true,
    id: savedId,
    status,
    url: `https://civitai.com/articles/${savedId}`,
    editUrl: `https://civitai.com/articles/${savedId}/edit`,
  };
}
