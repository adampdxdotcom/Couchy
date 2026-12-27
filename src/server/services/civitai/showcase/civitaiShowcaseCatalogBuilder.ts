import { db } from '../../../db.ts';
import { getCivitaiUploadedModelsPerformance } from '../models/civitaiModelPerformanceService.ts';
import { listCivitaiDraftAndScheduledModels } from '../upload/civitaiModelDraftsService.ts';
import { listMyCivitaiArticles } from '../articles/civitaiArticlesService.ts';
import { getCivitaiPostEditDetails } from '../sharing/civitaiPostEditService.ts';
import type {
  CivitaiShowcaseCatalogItem,
  CivitaiShowcaseStateResponse,
} from '../../../../shared/civitaiShowcaseTypes.ts';

interface DraftImageCatalogRow {
  civitai_post_id: number;
  civitai_image_id: number | null;
  image_id: number;
  status: string | null;
  scheduled_at: string | null;
  title: string | null;
  post_images_json: string | null;
  filename: string | null;
  content_hash: string | null;
  character_name: string | null;
  created_at: string | null;
}

interface AccountPostCatalogRow {
  civitai_post_id: number;
  primary_image_id: number | null;
  thumbnail_url: string | null;
  post_images_json: string | null;
  post_created_at: string | null;
}

interface ParsedPostImage {
  civitaiImageId?: number;
  id?: number;
  localImageId?: number | null;
  url?: string | null;
}

function parseIsoSafe(raw: string | null | undefined): string | null {
  if (!raw || !String(raw).trim()) return null;
  const ms = Date.parse(String(raw).trim());
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function parsePostImages(raw: string | null | undefined): ParsedPostImage[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ParsedPostImage[]) : [];
  } catch {
    return [];
  }
}

/**
 * Ensures scheduled Couchy image posts have their remote `civitai_image_id` populated
 * in `image_civitai_drafts` so unreleased scheduled photos can be picked in Showcase Manager.
 */
async function hydrateMissingScheduledImageIds(): Promise<void> {
  try {
    const missingPosts = db
      .prepare(
        `SELECT DISTINCT civitai_post_id
         FROM image_civitai_drafts
         WHERE LOWER(COALESCE(status, '')) = 'scheduled'
           AND scheduled_at IS NOT NULL
           AND TRIM(scheduled_at) != ''
           AND civitai_image_id IS NULL
         ORDER BY scheduled_at ASC
         LIMIT 8`
      )
      .all() as Array<{ civitai_post_id: number }>;

    if (missingPosts.length === 0) return;
    await Promise.all(
      missingPosts.map((row) =>
        getCivitaiPostEditDetails(Number(row.civitai_post_id)).catch(() => null)
      )
    );
  } catch {
    // Best-effort hydration; never block catalog loading
  }
}

/**
 * Reads both Scheduled and Published Civitai images from `image_civitai_drafts`
 * and `civitai_account_posts` with fast local thumbnails or Civitai CDN previews.
 */
async function buildImagesCatalog(): Promise<CivitaiShowcaseCatalogItem[]> {
  await hydrateMissingScheduledImageIds();

  const byId = new Map<number, CivitaiShowcaseCatalogItem>();
  const nowMs = Date.now();

  try {
    const draftRows = db
      .prepare(
        `SELECT
           d.civitai_post_id,
           d.civitai_image_id,
           d.image_id,
           d.status,
           d.scheduled_at,
           d.title,
           d.post_images_json,
           d.created_at,
           i.filename,
           i.content_hash,
           (
             SELECT c.name
             FROM image_characters ic
             JOIN characters c ON c.id = ic.character_id
             WHERE ic.image_content_hash = i.content_hash
               AND ic.status IN ('confirmed', 'suggested')
             ORDER BY CASE WHEN ic.status = 'confirmed' THEN 0 ELSE 1 END, ic.id ASC
             LIMIT 1
           ) AS character_name
         FROM image_civitai_drafts d
         LEFT JOIN images i ON i.id = d.image_id
         WHERE LOWER(COALESCE(d.status, '')) IN ('scheduled', 'published')
         ORDER BY
           CASE WHEN LOWER(COALESCE(d.status, '')) = 'scheduled' THEN 0 ELSE 1 END ASC,
           COALESCE(d.scheduled_at, d.created_at) DESC,
           d.id DESC
         LIMIT 400`
      )
      .all() as DraftImageCatalogRow[];

    for (const row of draftRows) {
      const statusLower = String(row.status || '').toLowerCase();
      const scheduledIso = parseIsoSafe(row.scheduled_at);
      const isScheduled =
        statusLower === 'scheduled' && scheduledIso !== null && Date.parse(scheduledIso) > nowMs;
      const hashParam = row.content_hash ? `?h=${row.content_hash.slice(0, 12)}` : '';
      const localThumb = row.image_id ? `/api/images/${row.image_id}/thumbnail${hashParam}` : null;
      const charName = row.character_name?.trim() || null;
      const displayTitle =
        row.title?.trim() || charName || row.filename?.trim() || `Post #${row.civitai_post_id}`;

      const registerImage = (imgId: number, thumb: string | null) => {
        if (!Number.isInteger(imgId) || imgId <= 0) return;
        const existing = byId.get(imgId);
        // Prefer scheduled entry or local-thumbnail entry over CDN-only entry
        if (existing && (existing.status === 'scheduled' || (!isScheduled && existing.thumbnailUrl))) {
          return;
        }
        byId.set(imgId, {
          entityType: 'Image',
          entityId: imgId,
          title: displayTitle,
          subtitle: charName ? `${charName} · Post #${row.civitai_post_id}` : `Post #${row.civitai_post_id}`,
          thumbnailUrl: thumb,
          url: `https://civitai.com/images/${imgId}`,
          status: isScheduled ? 'scheduled' : 'published',
          scheduledAt: isScheduled ? scheduledIso : null,
          civitaiPostId: Number(row.civitai_post_id) || null,
          characterName: charName,
        });
      };

      if (row.civitai_image_id) {
        registerImage(Number(row.civitai_image_id), localThumb);
      }

      // Also unpack multi-image stack entries from post_images_json
      for (const pi of parsePostImages(row.post_images_json)) {
        const imgId = Number(pi.civitaiImageId ?? pi.id);
        if (!Number.isInteger(imgId) || imgId <= 0) continue;
        const matchedLocal =
          pi.localImageId && Number(pi.localImageId) > 0
            ? `/api/images/${Number(pi.localImageId)}/thumbnail`
            : Number(row.civitai_image_id) === imgId
            ? localThumb
            : null;
        registerImage(imgId, matchedLocal || pi.url || null);
      }
    }
  } catch {
    // Ignore if image_civitai_drafts is unavailable
  }

  // Merge all synced Civitai account posts (includes direct Civitai uploads & model showcase posts)
  try {
    const accountRows = db
      .prepare(
        `SELECT civitai_post_id, primary_image_id, thumbnail_url, post_images_json, post_created_at
         FROM civitai_account_posts
         ORDER BY post_created_at DESC, civitai_post_id DESC
         LIMIT 250`
      )
      .all() as AccountPostCatalogRow[];

    for (const row of accountRows) {
      const postImages = parsePostImages(row.post_images_json);
      if (postImages.length > 0) {
        for (const pi of postImages) {
          const imgId = Number(pi.civitaiImageId ?? pi.id);
          if (!Number.isInteger(imgId) || imgId <= 0 || byId.has(imgId)) continue;
          const localThumb =
            pi.localImageId && Number(pi.localImageId) > 0
              ? `/api/images/${Number(pi.localImageId)}/thumbnail`
              : null;
          byId.set(imgId, {
            entityType: 'Image',
            entityId: imgId,
            title: `Post #${row.civitai_post_id}`,
            subtitle: `Image #${imgId}`,
            thumbnailUrl: localThumb || pi.url || row.thumbnail_url || null,
            url: `https://civitai.com/images/${imgId}`,
            status: 'published',
            scheduledAt: null,
            civitaiPostId: Number(row.civitai_post_id) || null,
            characterName: null,
          });
        }
      } else if (row.primary_image_id && !byId.has(Number(row.primary_image_id))) {
        const imgId = Number(row.primary_image_id);
        byId.set(imgId, {
          entityType: 'Image',
          entityId: imgId,
          title: `Post #${row.civitai_post_id}`,
          subtitle: `Image #${imgId}`,
          thumbnailUrl: row.thumbnail_url || null,
          url: `https://civitai.com/images/${imgId}`,
          status: 'published',
          scheduledAt: null,
          civitaiPostId: Number(row.civitai_post_id) || null,
          characterName: null,
        });
      }
    }
  } catch {
    // Ignore if civitai_account_posts is unavailable
  }

  return Array.from(byId.values());
}

/**
 * Builds the complete creator picker catalog of Published & Scheduled Models,
 * Published Articles, and Published & Scheduled Images.
 */
export async function buildOwnerShowcaseCatalog(): Promise<
  CivitaiShowcaseStateResponse['itemCatalog']
> {
  const [modelsRes, draftsRes, articlesRes, imageItems] = await Promise.all([
    getCivitaiUploadedModelsPerformance({ forceRefresh: false }).catch(() => null),
    listCivitaiDraftAndScheduledModels().catch(() => null),
    listMyCivitaiArticles().catch(() => null),
    buildImagesCatalog(),
  ]);

  const modelById = new Map<number, CivitaiShowcaseCatalogItem>();
  const nowMs = Date.now();

  // Include scheduled models first so upcoming releases can be curated & release-locked
  for (const draft of draftsRes?.items ?? []) {
    const isModelScheduled = draft.status.toLowerCase() === 'scheduled';
    const scheduledIso =
      parseIsoSafe(draft.publishedAt) ||
      parseIsoSafe(
        draft.versions.find((v) => v.status.toLowerCase() === 'scheduled' && v.publishedAt)
          ?.publishedAt
      );
    if (!isModelScheduled || !scheduledIso || Date.parse(scheduledIso) <= nowMs) continue;
    const id = Number(draft.id);
    if (!Number.isInteger(id) || id <= 0) continue;
    modelById.set(id, {
      entityType: 'Model',
      entityId: id,
      title: draft.name,
      subtitle: `${draft.type} · Scheduled · #${id}`,
      thumbnailUrl: null,
      url: draft.url || `https://civitai.com/models/${id}`,
      status: 'scheduled',
      scheduledAt: scheduledIso,
      characterName: null,
    });
  }

  for (const m of modelsRes?.items ?? []) {
    const id = Number(m.civitaiId);
    if (!Number.isInteger(id) || id <= 0) continue;
    const existing = modelById.get(id);
    if (existing) {
      // Enrich scheduled model with preview image / character if available
      if (!existing.thumbnailUrl && m.previewUrl) existing.thumbnailUrl = m.previewUrl;
      if (!existing.characterName && m.linkedCharacter?.name) {
        existing.characterName = m.linkedCharacter.name;
      }
      continue;
    }
    modelById.set(id, {
      entityType: 'Model',
      entityId: id,
      title: m.name,
      subtitle: `${m.type}${m.linkedCharacter ? ` · ${m.linkedCharacter.name}` : ''} · #${id}`,
      thumbnailUrl: m.previewUrl || null,
      url: m.civitaiUrl || `https://civitai.com/models/${id}`,
      status: 'published',
      scheduledAt: null,
      characterName: m.linkedCharacter?.name ?? null,
    });
  }

  const articleItems: CivitaiShowcaseCatalogItem[] = (articlesRes?.items ?? [])
    .filter((a) => a.status === 'Published')
    .map((a) => ({
      entityType: 'Article' as const,
      entityId: a.id,
      title: a.title,
      subtitle: `Published · #${a.id}`,
      thumbnailUrl: a.coverImageUrl || null,
      url: a.url || `https://civitai.com/articles/${a.id}`,
      status: 'published' as const,
      scheduledAt: null,
    }));

  return {
    Model: Array.from(modelById.values()),
    Article: articleItems,
    Image: imageItems,
  };
}
