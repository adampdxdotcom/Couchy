import { db } from '../../../db.ts';
import { resolveImageDiskPath } from '../../scannerService.ts';
import { prepareCivitaiImagePayload } from '../sharing/civitaiImagePayload.ts';
import { CivitaiMcpClient, CivitaiPayloadTooLargeError } from '../core/civitaiMcpClient.ts';
import type { CivitaiTrpcClient } from '../core/civitaiTrpcClient.ts';
import { fetchCivitaiPostEditUnfiltered } from '../core/civitaiDualDomainPostFetch.ts';
import {
  CivitaiModelEditValidationError,
  type CivitaiModelEditDeps,
} from './civitaiModelEditHelpers.ts';

/**
 * Uploads selected local gallery images via Civitai MCP (falling back to JPEG on 413)
 * and appends them to an existing showcase post or creates a draft post for the version.
 */
export async function uploadAndAttachSampleImages(params: {
  apiKey: string;
  trpc: CivitaiTrpcClient;
  deps?: CivitaiModelEditDeps;
  addSampleImageIds: number[];
  uploadMode: 'original_png' | 'jpeg_exif';
  postId: number | null;
  versionId: number;
  modelName: string;
  cleanTitle: string;
  cleanDetail: string;
}): Promise<{ postId: number | null; addedImageCount: number }> {
  const {
    apiKey,
    trpc,
    deps,
    addSampleImageIds,
    uploadMode,
    versionId,
    modelName,
    cleanTitle,
    cleanDetail,
  } = params;
  let { postId } = params;

  const mcpClient = new CivitaiMcpClient(apiKey, {
    fetchFn: deps?.fetchFn,
    ...deps?.mcpDeps,
  });
  await mcpClient.initialize();
  await mcpClient.verifyAccountReady();

  const imgLookup = db.prepare(
    `SELECT id, filename, relative_path, width, height FROM images WHERE id = ?`
  );
  const uploadedImages: Array<{ uuid: string; width: number; height: number; name: string }> = [];

  for (const imgId of addSampleImageIds) {
    const imgRow = imgLookup.get(imgId) as
      | { id: number; filename: string; relative_path: string; width: number | null; height: number | null }
      | undefined;
    if (!imgRow) {
      throw new CivitaiModelEditValidationError(`Selected gallery image #${imgId} was not found.`);
    }

    const diskPath = resolveImageDiskPath(imgRow);
    let prepared = await prepareCivitaiImagePayload(
      imgRow.id,
      diskPath,
      Number(imgRow.width || 0),
      Number(imgRow.height || 0),
      uploadMode
    );

    let uploaded: { uuid: string; width?: number; height?: number };
    try {
      uploaded = await mcpClient.uploadImage({
        base64Data: prepared.base64Data,
        contentType: prepared.contentType,
      });
    } catch (err) {
      if (err instanceof CivitaiPayloadTooLargeError && uploadMode !== 'jpeg_exif') {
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

    uploadedImages.push({
      uuid: uploaded.uuid,
      width: uploaded.width || prepared.width || 1024,
      height: uploaded.height || prepared.height || 1024,
      name: imgRow.filename || `image-${imgRow.id}.jpg`,
    });
  }

  let addedImageCount = 0;
  if (postId) {
    // Append uploaded images after ALL existing post images across both .red and .com
    const existing = await fetchCivitaiPostEditUnfiltered(apiKey, postId, deps).catch(() => null);
    let nextIndex = Array.isArray(existing?.rawPost?.images) ? existing.rawPost.images.length : 0;
    for (const img of uploadedImages) {
      await trpc.mutate('post.addImage', {
        postId,
        url: img.uuid,
        name: img.name,
        width: img.width,
        height: img.height,
        index: nextIndex,
        type: 'image',
      });
      nextIndex += 1;
      addedImageCount += 1;
    }
  } else {
    // No post existed for this version yet — create a draft showcase post with the new images
    const created = await mcpClient.createDraftPost({
      title: cleanTitle || modelName,
      detail: cleanDetail || undefined,
      modelVersionId: versionId,
      images: uploadedImages.map(({ uuid, width, height }) => ({ uuid, width, height })),
    });
    postId = created.postId;
    addedImageCount = uploadedImages.length;
  }

  return { postId, addedImageCount };
}
