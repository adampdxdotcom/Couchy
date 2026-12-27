import { db } from '../../../db.ts';
import { resolveImageDiskPath } from '../../scannerService.ts';
import { prepareCivitaiImagePayload } from './civitaiImagePayload.ts';
import {
  CivitaiMcpClient,
  CivitaiPayloadTooLargeError,
} from '../core/civitaiMcpClient.ts';
import {
  CivitaiPostEditValidationError,
  type CivitaiPostEditDeps,
  type requireUnfilteredPostEdit,
} from './civitaiPostEditParser.ts';
import type {
  CivitaiPostEditDetailsResponse,
  CivitaiShareUploadMode,
} from '../../../../shared/apiTypes.ts';

type PostEditTrpcClient = Awaited<ReturnType<typeof requireUnfilteredPostEdit>>['trpc'];

interface LocalImageRow {
  id: number;
  filename: string;
  content_hash: string;
  relative_path: string;
  width: number | null;
  height: number | null;
  is_uploaded_reference: number;
}

interface AddedDraftRecord {
  imageId: number;
  contentHash: string;
  remoteImageId: number | null;
  uploadMode: CivitaiShareUploadMode;
}

export interface PostEditImageAttachResult {
  localToRemoteId: Map<number, number>;
  addedCount: number;
  jpegFallbackCount: number;
}

/**
 * Uploads new local images via Civitai MCP (with automatic JPEG EXIF fallback on payload-too-large),
 * attaches them to the remote post via `post.addImage`, and records local SQLite draft rows.
 */
export async function uploadAndAttachPostEditImages(params: {
  postId: number;
  apiKey: string;
  trpc: PostEditTrpcClient;
  current: CivitaiPostEditDetailsResponse;
  addLocalIds: number[];
  requestedTitle?: string;
  deps?: CivitaiPostEditDeps;
}): Promise<PostEditImageAttachResult> {
  const { postId, apiKey, trpc, current, addLocalIds, requestedTitle, deps } = params;

  const localToRemoteId = new Map<number, number>();
  let addedCount = 0;
  let jpegFallbackCount = 0;

  if (addLocalIds.length === 0) {
    return { localToRemoteId, addedCount, jpegFallbackCount };
  }

  const mcpClient = new CivitaiMcpClient(apiKey, {
    fetchFn: deps?.fetchFn,
    ...deps?.mcpDeps,
  });
  await mcpClient.initialize();
  await mcpClient.verifyAccountReady();

  const imgLookup = db.prepare(
    `SELECT id, filename, content_hash, relative_path, width, height, COALESCE(is_uploaded_reference, 0) AS is_uploaded_reference
     FROM images WHERE id = ?`
  );

  let nextIndex =
    current.images.length > 0
      ? Math.max(...current.images.map((i) => i.index)) + 1
      : 0;

  const addedDraftRecords: AddedDraftRecord[] = [];

  for (const localId of addLocalIds) {
    const imgRow = imgLookup.get(localId) as LocalImageRow | undefined;
    if (!imgRow) {
      throw new CivitaiPostEditValidationError(`Selected image #${localId} was not found.`);
    }

    const diskPath = resolveImageDiskPath(imgRow);
    let usedMode: CivitaiShareUploadMode = 'original_png';
    let prepared = await prepareCivitaiImagePayload(
      imgRow.id,
      diskPath,
      Number(imgRow.width || 0),
      Number(imgRow.height || 0),
      'original_png'
    );

    let uploaded: { uuid: string; width?: number; height?: number };
    try {
      uploaded = await mcpClient.uploadImage({
        base64Data: prepared.base64Data,
        contentType: prepared.contentType,
      });
    } catch (err) {
      if (err instanceof CivitaiPayloadTooLargeError) {
        usedMode = 'jpeg_exif';
        jpegFallbackCount += 1;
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

    const addResult = await trpc.mutate<any>('post.addImage', {
      postId,
      url: uploaded.uuid,
      name: imgRow.filename || `image-${imgRow.id}.png`,
      width: uploaded.width || prepared.width || 1024,
      height: uploaded.height || prepared.height || 1024,
      index: nextIndex,
      type: 'image',
    });
    nextIndex += 1;
    addedCount += 1;

    const remoteImageId = Number(addResult?.id || 0) || null;
    if (remoteImageId) {
      localToRemoteId.set(localId, remoteImageId);
    }
    addedDraftRecords.push({
      imageId: imgRow.id,
      contentHash: imgRow.content_hash,
      remoteImageId,
      uploadMode: usedMode,
    });
  }

  // Record newly attached local images in SQLite so Gallery & Inspector badges stay accurate
  const effectiveTitle = (requestedTitle ?? current.title).trim();
  const publishedUrl = current.status === 'published' ? current.viewUrl : null;
  const scheduledAt = current.status === 'scheduled' ? current.publishedAt : null;

  const insertStmt = db.prepare(
    `INSERT INTO image_civitai_drafts
      (image_id, image_content_hash, civitai_post_id, civitai_image_id, draft_url, published_url, title, upload_mode, model_version_id, status, scheduled_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  const existsStmt = db.prepare(
    `SELECT id FROM image_civitai_drafts WHERE civitai_post_id = ? AND image_id = ? LIMIT 1`
  );

  const insertTx = db.transaction(() => {
    for (const rec of addedDraftRecords) {
      if (existsStmt.get(postId, rec.imageId)) continue;
      insertStmt.run(
        rec.imageId,
        rec.contentHash,
        postId,
        rec.remoteImageId,
        current.editUrl,
        publishedUrl,
        effectiveTitle,
        rec.uploadMode,
        current.modelVersionId,
        current.status,
        scheduledAt
      );
    }
  });
  insertTx();

  return { localToRemoteId, addedCount, jpegFallbackCount };
}
