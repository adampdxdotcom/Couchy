import { db } from '../../../db.ts';
import { appConfig } from '../../../config.ts';
import { logger } from '../../../logger.ts';
import {
  CivitaiTrpcClient,
  CivitaiTrpcError,
  type CivitaiTrpcClientDeps,
} from '../core/civitaiTrpcClient.ts';
import { deleteCivitaiScheduledEvent } from '../schedule/civitaiScheduleHistoryService.ts';
import type { CivitaiDomain, CivitaiPostDeleteResponse } from '../../../../shared/apiTypes.ts';

export class CivitaiPostDeleteValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CivitaiPostDeleteValidationError';
  }
}

export interface CivitaiPostDeleteDeps extends CivitaiTrpcClientDeps {
  apiKey?: string;
}

function isNotFoundTrpcError(err: unknown): boolean {
  if (err instanceof CivitaiTrpcError) {
    if (err.status === 404) return true;
    const msg = err.message.toLowerCase();
    return msg.includes('not found') || msg.includes('no post');
  }
  return false;
}

function isAuthTrpcError(err: unknown): boolean {
  return err instanceof CivitaiTrpcError && (err.status === 401 || err.status === 403);
}

/**
 * Deletes an image post on Civitai via tRPC `post.delete` (trying `civitai.red` first,
 * falling back to `civitai.com`) and removes all local SQLite draft/schedule links for that post.
 * Local image files on disk and in Couchy's gallery are never touched.
 */
export async function deleteCivitaiPost(
  postId: number,
  deps?: CivitaiPostDeleteDeps
): Promise<CivitaiPostDeleteResponse> {
  const numericPostId = Number(postId);
  if (!Number.isInteger(numericPostId) || numericPostId <= 0) {
    throw new CivitaiPostDeleteValidationError('A valid Civitai post ID is required.');
  }

  const apiKey = (deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  if (!apiKey) {
    throw new CivitaiPostDeleteValidationError('CIVITAI_API_KEY is not configured.');
  }

  const primaryDomain: CivitaiDomain = deps?.domain ?? 'civitai.red';
  const fallbackDomain: CivitaiDomain =
    primaryDomain === 'civitai.red' ? 'civitai.com' : 'civitai.red';

  const primaryTrpc = new CivitaiTrpcClient(apiKey, { ...deps, domain: primaryDomain });
  const fallbackTrpc = new CivitaiTrpcClient(apiKey, { ...deps, domain: fallbackDomain });

  let alreadyDeletedRemotely = false;
  try {
    await primaryTrpc.mutate('post.delete', { id: numericPostId });
  } catch (primaryErr) {
    if (isNotFoundTrpcError(primaryErr)) {
      alreadyDeletedRemotely = true;
    } else if (isAuthTrpcError(primaryErr)) {
      throw primaryErr;
    } else {
      // Retry on the alternate domain if the first host failed transiently or rejected the host
      try {
        await fallbackTrpc.mutate('post.delete', { id: numericPostId });
      } catch (fallbackErr) {
        if (isNotFoundTrpcError(fallbackErr)) {
          alreadyDeletedRemotely = true;
        } else {
          throw primaryErr;
        }
      }
    }
  }

  // Clean up local draft/schedule and account-post tracking rows for this post
  let removedLocalRows = 0;
  const cleanupTx = db.transaction(() => {
    const draftDel = db
      .prepare(`DELETE FROM image_civitai_drafts WHERE civitai_post_id = ?`)
      .run(numericPostId);
    removedLocalRows += Number(draftDel.changes || 0);

    try {
      db.prepare(`DELETE FROM civitai_account_posts WHERE civitai_post_id = ?`).run(numericPostId);
    } catch {
      // Table may not exist in older/minimal test DBs
    }

    deleteCivitaiScheduledEvent(`post-${numericPostId}`);
  });
  cleanupTx();

  logger.info(
    'CivitaiPostDelete',
    `Deleted Civitai post #${numericPostId} (localRowsRemoved=${removedLocalRows}, alreadyDeletedRemotely=${alreadyDeletedRemotely})`
  );

  return {
    ok: true,
    postId: numericPostId,
    removedLocalRows,
    alreadyDeletedRemotely,
  };
}
