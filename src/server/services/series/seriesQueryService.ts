import { db } from '../../db.ts';
import type {
  ImageRecord,
  ImageSeriesItem,
  ImageSeriesKind,
} from '../../../shared/types.ts';

import { normalizeHttpUrl } from '../../../shared/utils.ts';
import { parseChatSnapshot } from './seriesHelpers.ts';

type ShareSummary = NonNullable<ImageRecord['civitaiShareSummary']>;

interface RawSeriesMemberRow {
  series_id: number;
  series_kind: string | null;
  poster_image_id: number | null;
  image_id: number;
  step_order: number;
  chat_snapshot_json?: string | null;
  has_chat?: number;
  item_created_at: string;
  filename: string;
  content_hash: string;
  width: number;
  height: number;
  is_missing: number;
  is_uploaded_reference: number;
  provenance_json?: string | null;
  is_favorite: number;
  rating: number;
  is_rejected: number;
  is_archived: number;
}

function normalizeSeriesKind(raw: string | null | undefined): ImageSeriesKind {
  return raw === 'multi_shot' ? 'multi_shot' : 'iterative';
}

function extractInspirationSourceUrl(rawProvenance: string | null | undefined): string | null {
  if (!rawProvenance || !rawProvenance.trim()) return null;
  try {
    const parsed = JSON.parse(rawProvenance);
    return normalizeHttpUrl(parsed?.sourceUrl);
  } catch {
    return null;
  }
}

function buildSeriesItemRecord(
  r: RawSeriesMemberRow,
  includeChatSnapshot = true
): ImageSeriesItem {
  const hashParam = r.content_hash ? `?h=${String(r.content_hash).slice(0, 12)}` : '';
  const chatSnapshot = includeChatSnapshot ? parseChatSnapshot(r.chat_snapshot_json) : [];
  const hasChat = includeChatSnapshot ? chatSnapshot.length > 0 : Boolean(r.has_chat);
  const isUploadedReference = Boolean(r.is_uploaded_reference);
  return {
    seriesId: r.series_id,
    imageId: r.image_id,
    stepOrder: r.step_order,
    filename: r.filename,
    thumbnailUrl: `/api/images/${r.image_id}/thumbnail${hashParam}`,
    originalUrl: `/api/images/${r.image_id}/file`,
    width: r.width,
    height: r.height,
    isFavorite: Boolean(r.is_favorite),
    rating: Number(r.rating || 0),
    createdAt: r.item_created_at,
    hasChat,
    chatSnapshot,
    isUploadedReference,
    inspirationSourceUrl: isUploadedReference
      ? extractInspirationSourceUrl(r.provenance_json)
      : null,
    isRejected: Boolean(r.is_rejected),
    isArchived: Boolean(r.is_archived),
  };
}

/** Merges Civitai share summaries across visible members of a collapsed stack. */
function mergeCivitaiShareSummary(
  current: ShareSummary | null,
  incoming: ShareSummary
): ShareSummary {
  if (!current) return { ...incoming };
  const rank = (status: string) =>
    status === 'published' ? 3 : status === 'scheduled' ? 2 : 1;
  const incomingWins = rank(incoming.status) > rank(current.status);
  const nextStatus = incomingWins ? incoming.status : current.status;
  return {
    status: nextStatus,
    scheduledAt:
      nextStatus === 'scheduled'
        ? incomingWins
          ? incoming.scheduledAt ?? null
          : current.scheduledAt ?? incoming.scheduledAt ?? null
        : null,
    totalDrafts: Math.max(current.totalDrafts, incoming.totalDrafts),
    publishedCount: Math.max(current.publishedCount, incoming.publishedCount),
    reactionCount: Math.max(current.reactionCount, incoming.reactionCount),
    commentCount: Math.max(current.commentCount, incoming.commentCount),
    hasActivity: current.hasActivity || incoming.hasActivity,
    hasUnseenActivity: current.hasUnseenActivity || incoming.hasUnseenActivity,
    primaryUrl: incomingWins ? incoming.primaryUrl : current.primaryUrl,
  };
}

/**
 * Enriches a single hydrated ImageRecord (for GET /api/images/:id) with its series items and chat snapshot.
 */
export function enrichSingleImageWithSeries(
  img: ImageRecord,
  preferredSeriesId?: number | null
): ImageRecord {
  const memberships = db
    .prepare(
      `SELECT isi.series_id, isi.step_order, s.poster_image_id, s.series_kind,
              (SELECT MAX(step_order) FROM image_series_items WHERE series_id = isi.series_id) AS max_step
       FROM image_series_items isi
       JOIN image_series s ON s.id = isi.series_id
       WHERE isi.image_id = ?
       ORDER BY (isi.series_id = COALESCE(?, -1)) DESC,
                (s.poster_image_id = ?) DESC,
                (isi.step_order = max_step) DESC,
                isi.series_id DESC`
    )
    .all(img.id, preferredSeriesId ?? null, img.id) as {
    series_id: number;
    step_order: number;
    poster_image_id: number | null;
    series_kind: string | null;
    max_step: number;
  }[];

  if (memberships.length === 0) {
    return {
      ...img,
      seriesId: null,
      seriesKind: 'iterative',
      seriesCount: 1,
      seriesItems: [],
      hasChat: false,
      chatSnapshot: [],
    };
  }

  const chosenSeriesId = memberships[0].series_id;
  const chosenSeriesKind = normalizeSeriesKind(memberships[0].series_kind);
  const memberRows = db
    .prepare(
      `SELECT
         isi.series_id, s.series_kind, s.poster_image_id, isi.image_id, isi.step_order,
         isi.chat_snapshot_json, isi.created_at AS item_created_at,
         i.filename, i.content_hash, i.width, i.height, i.is_missing,
         COALESCE(i.is_uploaded_reference, 0) AS is_uploaded_reference,
         im.provenance_json,
         COALESCE(r.is_favorite, 0) AS is_favorite,
         COALESCE(r.rating, 0) AS rating,
         COALESCE(r.is_rejected, 0) AS is_rejected,
         COALESCE(r.is_archived, 0) AS is_archived
       FROM image_series_items isi
       JOIN image_series s ON s.id = isi.series_id
       JOIN images i ON i.id = isi.image_id
       LEFT JOIN image_metadata im ON im.image_id = i.id
       LEFT JOIN ratings r ON r.content_hash = i.content_hash
       WHERE isi.series_id = ? AND i.is_missing = 0
       ORDER BY isi.step_order ASC`
    )
    .all(chosenSeriesId) as RawSeriesMemberRow[];

  const seriesItems = memberRows.map((r) => buildSeriesItemRecord(r, true));
  const matchingItem = seriesItems.find((si) => si.imageId === img.id);

  return {
    ...img,
    seriesId: chosenSeriesId,
    seriesKind: chosenSeriesKind,
    seriesCount: seriesItems.length,
    seriesItems,
    hasChat: Boolean(matchingItem?.hasChat),
    chatSnapshot: matchingItem?.chatSnapshot || [],
  };
}

/**
 * Collapses image series in a gallery pool so that each series is represented by a single card:
 * - The hearted (`isFavorite`) / `poster_image_id` member if one exists in the active pool
 * - Otherwise the most recent (`MAX(step_order)`) member in the active pool.
 * Standalone images not in any series are returned as-is.
 * Uses a lightweight `hasChat` flag instead of parsing full `chat_snapshot_json` transcripts.
 */
export function collapseSeriesInGalleryPool(pool: ImageRecord[]): ImageRecord[] {
  if (pool.length === 0) return [];

  const allSeriesMemberRows = db
    .prepare(
      `SELECT
         isi.series_id, s.series_kind, s.poster_image_id, isi.image_id, isi.step_order,
         (isi.chat_snapshot_json IS NOT NULL
          AND TRIM(isi.chat_snapshot_json) != ''
          AND TRIM(isi.chat_snapshot_json) != '[]') AS has_chat,
         isi.created_at AS item_created_at,
         i.filename, i.content_hash, i.width, i.height, i.is_missing,
         COALESCE(i.is_uploaded_reference, 0) AS is_uploaded_reference,
         im.provenance_json,
         COALESCE(r.is_favorite, 0) AS is_favorite,
         COALESCE(r.rating, 0) AS rating,
         COALESCE(r.is_rejected, 0) AS is_rejected,
         COALESCE(r.is_archived, 0) AS is_archived
       FROM image_series_items isi
       JOIN image_series s ON s.id = isi.series_id
       JOIN images i ON i.id = isi.image_id
       LEFT JOIN image_metadata im ON im.image_id = i.id
       LEFT JOIN ratings r ON r.content_hash = i.content_hash
       WHERE i.is_missing = 0
       ORDER BY isi.series_id ASC, isi.step_order ASC`
    )
    .all() as RawSeriesMemberRow[];

  if (allSeriesMemberRows.length === 0) {
    return pool;
  }

  const poolById = new Map<number, ImageRecord>();
  for (const img of pool) {
    poolById.set(img.id, img);
  }

  const membersBySeries = new Map<number, RawSeriesMemberRow[]>();
  const imageIdsInAnySeries = new Set<number>();
  const seriesCountByImageId = new Map<number, number>();

  for (const row of allSeriesMemberRows) {
    imageIdsInAnySeries.add(row.image_id);
    seriesCountByImageId.set(row.image_id, (seriesCountByImageId.get(row.image_id) ?? 0) + 1);
    const list = membersBySeries.get(row.series_id);
    if (list) list.push(row);
    else membersBySeries.set(row.series_id, [row]);
  }

  const result: ImageRecord[] = [];

  // 1. Add all standalone images (not part of any series)
  for (const img of pool) {
    if (!imageIdsInAnySeries.has(img.id)) {
      result.push({
        ...img,
        seriesId: null,
        seriesCount: 1,
      });
    }
  }

  // 2. For each series, select its single representative card from the visible pool
  for (const [seriesId, members] of membersBySeries.entries()) {
    const visibleMembers = members.filter((m) => poolById.has(m.image_id));
    if (visibleMembers.length === 0) continue;

    const posterId = members[0]?.poster_image_id ?? null;
    // Prefer this stack's explicit poster_image_id; when unset (e.g. newly branched stack),
    // only fall back to an is_favorite image exclusive to this stack so shared hearted ancestors
    // never hijack a branched stack's cover.
    const posterMember =
      (posterId
        ? visibleMembers.find((m) => m.image_id === posterId && Boolean(m.is_favorite))
        : undefined) ||
      (!posterId
        ? [...visibleMembers]
            .reverse()
            .find(
              (m) => Boolean(m.is_favorite) && (seriesCountByImageId.get(m.image_id) ?? 0) <= 1
            )
        : undefined) ||
      visibleMembers[visibleMembers.length - 1];

    const baseRecord = poolById.get(posterMember.image_id);
    if (!baseRecord) continue;

    const seriesItems = members.map((r) => buildSeriesItemRecord(r, false));
    const repItem = seriesItems.find((si) => si.imageId === posterMember.image_id);
    const seriesKind = normalizeSeriesKind(members[0]?.series_kind);

    let mergedShareSummary = baseRecord.civitaiShareSummary ?? null;
    let latestFileMtime = baseRecord.fileMtime;
    for (const m of visibleMembers) {
      const rec = poolById.get(m.image_id);
      if (rec && rec.fileMtime > latestFileMtime) {
        latestFileMtime = rec.fileMtime;
      }
      if (rec?.civitaiShareSummary) {
        mergedShareSummary = mergeCivitaiShareSummary(mergedShareSummary, rec.civitaiShareSummary);
      }
    }

    // Use the latest member's fileMtime so stacks with an older hearted cover still sort by newest activity
    result.push({
      ...baseRecord,
      fileMtime: latestFileMtime,
      seriesId,
      seriesKind,
      seriesCount: seriesItems.length,
      seriesItems,
      hasChat: Boolean(repItem?.hasChat),
      chatSnapshot: [],
      civitaiShareSummary: mergedShareSummary,
    });
  }

  return result;
}
