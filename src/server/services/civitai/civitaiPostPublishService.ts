import { db } from '../../db.ts';
import { appConfig } from '../../config.ts';
import { logger } from '../../logger.ts';
import { CivitaiTrpcClient, type CivitaiTrpcClientDeps } from './civitaiTrpcClient.ts';
import { mapDraftRowToRecord } from './civitaiDraftStatsMapper.ts';
import {
  markCivitaiScheduledEventPublished,
  recordScheduledCivitaiPostByPostId,
} from './civitaiScheduleHistoryService.ts';
import type {
  CivitaiDomain,
  CivitaiDraftRecord,
  CivitaiPostPublishResponse,
} from '../../../shared/apiTypes.ts';

export const MIN_POST_SCHEDULE_LEAD_MS = 10 * 60 * 1000; // 10 minutes minimum lead time
const DEFAULT_SCAN_POLL_ATTEMPTS = 12;
const DEFAULT_SCAN_POLL_DELAY_MS = 1500;

export class CivitaiPostPublishValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CivitaiPostPublishValidationError';
  }
}

export interface CivitaiPostPublishDeps extends CivitaiTrpcClientDeps {
  apiKey?: string;
  scanPollAttempts?: number;
  scanPollDelayMs?: number;
}

/**
 * Validates that a scheduled post timestamp is a valid ISO date at least 10 minutes in the future.
 */
export function validatePostScheduleTimestamp(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) {
    throw new CivitaiPostPublishValidationError(
      'Please choose a future date and time to schedule this Civitai post.'
    );
  }
  const parsed = new Date(trimmed);
  const ms = parsed.getTime();
  if (!Number.isFinite(ms)) {
    throw new CivitaiPostPublishValidationError('Scheduled publish time is not a valid date.');
  }
  if (ms < Date.now() + MIN_POST_SCHEDULE_LEAD_MS - 30_000) {
    throw new CivitaiPostPublishValidationError(
      'Scheduled posts must be at least 10 minutes in the future.'
    );
  }
  return parsed.toISOString();
}

function inferDomainFromUrl(rawUrl?: string | null): CivitaiDomain {
  return rawUrl && rawUrl.toLowerCase().includes('civitai.red') ? 'civitai.red' : 'civitai.com';
}

/**
 * Polls `post.getEdit` briefly until Civitai finishes scanning uploaded images.
 * Aborts immediately if Civitai flags/blocks an image so the post remains a private Draft.
 */
export async function waitForPostImagesScanned(
  trpc: CivitaiTrpcClient,
  postId: number,
  options?: { maxAttempts?: number; delayMs?: number }
): Promise<void> {
  const maxAttempts = Math.max(1, options?.maxAttempts ?? DEFAULT_SCAN_POLL_ATTEMPTS);
  const delayMs = Math.max(0, options?.delayMs ?? DEFAULT_SCAN_POLL_DELAY_MS);

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const post = await trpc.query<any>('post.getEdit', { id: postId }).catch(() => null);
    const images: any[] = Array.isArray(post?.images) ? post.images : [];

    if (images.length > 0) {
      const blocked = images.filter((img) => {
        const ing = String(img?.ingestion || '').toLowerCase();
        return ing === 'blocked' || ing === 'error' || Boolean(img?.blockedFor);
      });
      if (blocked.length > 0) {
        const reason = blocked[0]?.blockedFor ? ` (${blocked[0].blockedFor})` : '';
        throw new Error(
          `Civitai flagged ${blocked.length} image(s) during scanning${reason}. The post was kept as a private draft so you can review it on Civitai.`
        );
      }

      const pending = images.filter((img) => {
        const ing = String(img?.ingestion || '').toLowerCase();
        return ing === 'pending' || ing === 'rescan';
      });
      if (pending.length === 0) {
        return;
      }
    } else if (post) {
      // Post loaded with no pending image metadata — ready to proceed
      return;
    }

    if (attempt < maxAttempts - 1 && delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }

  throw new Error(
    'Civitai is still scanning the uploaded image(s). Your post is safely saved as a draft — wait a moment and click Retry, or open it on Civitai.'
  );
}

/**
 * Publishes immediately or schedules an existing Civitai draft/scheduled post via `post.update`.
 * Sends ONLY `{ id, publishedAt }` (with superjson Date metadata) so title, detail, tags,
 * and linked modelVersionId set by `create_post` are never overwritten.
 */
export async function publishOrScheduleCivitaiPost(params: {
  postId: number;
  action: 'publish' | 'schedule';
  scheduledAt?: string | null;
  waitForScan?: boolean;
  domain?: CivitaiDomain;
  deps?: CivitaiPostPublishDeps;
}): Promise<CivitaiPostPublishResponse> {
  const apiKey = (params.deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  if (!apiKey) {
    throw new CivitaiPostPublishValidationError('CIVITAI_API_KEY is not configured.');
  }

  const postId = Number(params.postId);
  if (!Number.isInteger(postId) || postId <= 0) {
    throw new CivitaiPostPublishValidationError('A valid Civitai postId is required.');
  }

  const action = params.action === 'schedule' ? 'schedule' : 'publish';
  const targetIso =
    action === 'schedule'
      ? validatePostScheduleTimestamp(params.scheduledAt)
      : new Date().toISOString();

  const existingRows = db
    .prepare('SELECT * FROM image_civitai_drafts WHERE civitai_post_id = ? ORDER BY id ASC')
    .all(postId) as any[];

  const domain: CivitaiDomain =
    params.domain ??
    inferDomainFromUrl(existingRows[0]?.published_url || existingRows[0]?.draft_url);

  const trpc = new CivitaiTrpcClient(apiKey, {
    ...params.deps,
    domain: params.deps?.domain ?? domain,
  });

  if (params.waitForScan !== false) {
    await waitForPostImagesScanned(trpc, postId, {
      maxAttempts: params.deps?.scanPollAttempts,
      delayMs: params.deps?.scanPollDelayMs,
    });
  }

  // Send only `id` and `publishedAt` so existing post title, description, tags, and model link stay untouched
  await trpc.mutate(
    'post.update',
    { id: postId, publishedAt: targetIso },
    { values: { publishedAt: ['Date'] } }
  );

  const nextStatus: 'published' | 'scheduled' = action === 'schedule' ? 'scheduled' : 'published';
  const draftUrl = existingRows[0]?.draft_url || `https://${domain}/posts/${postId}/edit`;
  const publishedUrl =
    nextStatus === 'published' ? `https://${domain}/posts/${postId}` : null;
  const scheduledAt = nextStatus === 'scheduled' ? targetIso : null;

  if (existingRows.length > 0) {
    db.prepare(
      `UPDATE image_civitai_drafts
       SET status = ?,
           scheduled_at = ?,
           published_url = CASE WHEN ? = 'published' THEN COALESCE(published_url, ?) ELSE NULL END,
           stats_synced_at = datetime('now')
       WHERE civitai_post_id = ?`
    ).run(nextStatus, scheduledAt, nextStatus, publishedUrl, postId);
  }

  // Record Couchy-scheduled posts (and keep previously scheduled posts visible after Publish Now)
  const wasScheduled = existingRows.some(
    (r) => String(r.status || '').toLowerCase() === 'scheduled'
  );
  if (nextStatus === 'scheduled' && scheduledAt) {
    recordScheduledCivitaiPostByPostId(postId, { scheduledAt, status: 'scheduled' });
  } else if (nextStatus === 'published') {
    if (wasScheduled) {
      recordScheduledCivitaiPostByPostId(postId, {
        scheduledAt: targetIso,
        status: 'published',
        publishedUrl,
      });
    } else {
      markCivitaiScheduledEventPublished(`post-${postId}`, {
        publishedUrl,
        publishedAt: targetIso,
      });
    }
  }

  const refreshedRow = db
    .prepare('SELECT * FROM image_civitai_drafts WHERE civitai_post_id = ? ORDER BY id ASC LIMIT 1')
    .get(postId) as any;

  const draft: CivitaiDraftRecord | null = refreshedRow ? mapDraftRowToRecord(refreshedRow) : null;

  logger.info(
    'CivitaiPostPublish',
    nextStatus === 'scheduled'
      ? `Scheduled Civitai post #${postId} for ${scheduledAt}`
      : `Published Civitai post #${postId} (${publishedUrl})`
  );

  return {
    ok: true,
    postId,
    status: nextStatus,
    publishedAt: targetIso,
    scheduledAt,
    publishedUrl,
    draftUrl,
    draft,
  };
}
