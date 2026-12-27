import { db } from '../../../db.ts';
import { resolveImageDiskPath } from '../../scannerService.ts';
import { prepareCivitaiImagePayload } from '../sharing/civitaiImagePayload.ts';
import { CivitaiMcpClient, CivitaiPayloadTooLargeError } from '../core/civitaiMcpClient.ts';
import type { CivitaiTrpcClient } from '../core/civitaiTrpcClient.ts';
import type { CivitaiModelUploadJob } from '../../../../shared/civitaiUploadTypes.ts';
import type {
  CivitaiModelUploadDeps,
  NormalizedUploadRequest,
  SetUploadStepStatusFn,
} from './civitaiModelUploadValidation.ts';

/**
 * Polls `post.getEdit` briefly until Civitai finishes scanning uploaded sample images.
 * Halts with an explicit error if Civitai blocks an image before scheduled/immediate publish.
 */
async function waitForPostImagesScan(params: {
  trpc: CivitaiTrpcClient;
  postId: number;
  job: CivitaiModelUploadJob;
  setStepStatus: SetUploadStepStatusFn;
  pollIntervalMs: number;
  maxAttempts: number;
}): Promise<'scanned' | 'timeout'> {
  const { trpc, postId, job, setStepStatus, pollIntervalMs, maxAttempts } = params;
  job.scanStatus = 'pending';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const postEdit = await trpc.query<any>('post.getEdit', { id: postId }).catch(() => null);
    const images: any[] = Array.isArray(postEdit?.images) ? postEdit.images : [];

    if (images.length > 0) {
      const blocked = images.filter(
        (img) => String(img?.ingestion || '').toLowerCase() === 'blocked'
      );
      if (blocked.length > 0) {
        job.scanStatus = 'blocked';
        const reason = blocked[0]?.blockedFor ? ` (${blocked[0].blockedFor})` : '';
        throw new Error(
          `Civitai blocked ${blocked.length} sample image(s) during scanning${reason}. Review or replace them in the Civitai draft before publishing.`
        );
      }

      const pending = images.filter((img) => {
        const state = String(img?.ingestion || '').toLowerCase();
        return state === 'pending' || state === 'rescan' || !state;
      });
      const scannedCount = images.length - pending.length;
      setStepStatus(
        'images',
        'running',
        `Scanning sample images on Civitai (${scannedCount}/${images.length} scanned)`
      );

      if (pending.length === 0) {
        job.scanStatus = 'scanned';
        return 'scanned';
      }
    }

    if (attempt < maxAttempts && pollIntervalMs > 0) {
      await new Promise((r) => setTimeout(r, pollIntervalMs));
    }
  }

  job.scanStatus = 'timeout';
  return 'timeout';
}

/**
 * Step 4: Uploads selected local gallery sample images via MCP (with automatic 413
 * PNG-to-JPEG+EXIF fallback), attaches them to the model version post, and polls
 * Civitai's ingestion scan before scheduled/immediate publishing.
 */
export async function uploadAndScanSampleImagesStep(params: {
  apiKey: string;
  trpc: CivitaiTrpcClient;
  job: CivitaiModelUploadJob;
  request: NormalizedUploadRequest;
  uploadedPostImageCount: number;
  deps?: CivitaiModelUploadDeps;
  setStepStatus: SetUploadStepStatusFn;
}): Promise<number> {
  const { apiKey, trpc, job, request, deps, setStepStatus } = params;
  let uploadedCount = params.uploadedPostImageCount;

  if (request.sampleImageIds.length === 0) {
    setStepStatus('images', 'skipped', 'No sample images selected');
    return uploadedCount;
  }

  if (!job.createdPostId) {
    const mcpClient = new CivitaiMcpClient(apiKey, {
      fetchFn: deps?.fetchFn,
      ...deps?.mcpDeps,
    });
    await mcpClient.initialize();
    await mcpClient.verifyAccountReady();

    const uploadedImages: Array<{ uuid: string; width: number; height: number }> = [];
    const imgLookup = db.prepare(
      `SELECT id, relative_path, width, height FROM images WHERE id = ?`
    );

    for (let idx = 0; idx < request.sampleImageIds.length; idx++) {
      const imgId = request.sampleImageIds[idx];
      const imgRow = imgLookup.get(imgId) as
        | { id: number; relative_path: string; width: number | null; height: number | null }
        | undefined;
      if (!imgRow) {
        throw new Error(`Selected gallery image #${imgId} was not found.`);
      }

      setStepStatus(
        'images',
        'running',
        `Uploading sample image ${idx + 1} of ${request.sampleImageIds.length}`
      );

      const diskPath = resolveImageDiskPath(imgRow);
      let prepared = await prepareCivitaiImagePayload(
        imgRow.id,
        diskPath,
        Number(imgRow.width || 0),
        Number(imgRow.height || 0),
        request.sampleImageUploadMode
      );

      let uploaded: { uuid: string; width?: number; height?: number };
      try {
        uploaded = await mcpClient.uploadImage({
          base64Data: prepared.base64Data,
          contentType: prepared.contentType,
        });
      } catch (err) {
        if (
          err instanceof CivitaiPayloadTooLargeError &&
          request.sampleImageUploadMode !== 'jpeg_exif'
        ) {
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
      });
      job.imagesUploaded = uploadedImages.length;
      job.updatedAt = new Date().toISOString();
    }

    const postRes = await mcpClient.createDraftPost({
      title: request.samplePostTitle || request.modelName,
      detail: request.samplePostDetail || undefined,
      modelVersionId: job.createdVersionId,
      images: uploadedImages,
    });
    job.createdPostId = postRes.postId;
    uploadedCount = uploadedImages.length;
  }

  if (request.publishMode !== 'draft' && job.createdPostId) {
    const scanOutcome = await waitForPostImagesScan({
      trpc,
      postId: job.createdPostId,
      job,
      setStepStatus,
      pollIntervalMs: deps?.scanPollIntervalMs ?? 2000,
      maxAttempts: deps?.scanMaxAttempts ?? 15,
    });
    setStepStatus(
      'images',
      'completed',
      scanOutcome === 'scanned'
        ? `Uploaded & scanned ${uploadedCount} sample image(s)`
        : `Uploaded ${uploadedCount} image(s) (scan still finishing on Civitai)`
    );
  } else {
    setStepStatus(
      'images',
      'completed',
      `Attached ${uploadedCount} sample image(s) to draft post`
    );
  }

  return uploadedCount;
}
