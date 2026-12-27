import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPromoteDripSlots,
  renderPromotePostTitle,
} from '../src/shared/civitaiPromoteScheduler.ts';
import {
  CivitaiPromoteBatchError,
  cancelPromoteBatchJob,
  getPromoteBatchJob,
  resetPromoteBatchJobsForTests,
  startPromoteBatchJob,
} from '../src/server/services/civitai/schedule/civitaiPromoteBatchService.ts';
import type { CivitaiShareDraftResponse } from '../src/shared/apiCivitaiShareTypes.ts';

function waitForJobDone(jobId: string, timeoutMs = 3000): Promise<ReturnType<typeof getPromoteBatchJob>> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      const job = getPromoteBatchJob(jobId);
      if (job && job.status !== 'running') {
        resolve(job);
        return;
      }
      if (Date.now() - started > timeoutMs) {
        reject(new Error(`Timed out waiting for job ${jobId}`));
        return;
      }
      setTimeout(tick, 15);
    };
    tick();
  });
}

function makeFakeShareResponse(overrides: Partial<CivitaiShareDraftResponse>): CivitaiShareDraftResponse {
  return {
    ok: true,
    shareScope: 'custom',
    postId: 9001,
    domain: 'civitai.com',
    draftUrl: 'https://civitai.com/posts/9001/edit',
    publishedUrl: 'https://civitai.com/posts/9001',
    scheduledAt: new Date(Date.now() + 86_400_000).toISOString(),
    publishMode: 'schedule',
    uploadMode: 'original_png',
    uploadedCount: 4,
    jpegFallbackCount: 0,
    processingImageIds: [],
    draft: {
      id: 1,
      civitaiPostId: 9001,
      draftUrl: 'https://civitai.com/posts/9001/edit',
      publishedUrl: 'https://civitai.com/posts/9001',
      scheduledAt: new Date(Date.now() + 86_400_000).toISOString(),
      status: 'scheduled',
      civitaiImageId: null,
      title: 'Test Set',
      uploadMode: 'original_png',
      modelVersionId: 12345,
      createdAt: new Date().toISOString(),
      statsSyncedAt: null,
      commentsSyncedAt: null,
      reactionCount: 0,
      reactionBreakdown: { heartCount: 0, likeCount: 0, laughCount: 0, cryCount: 0 },
      commentCount: 0,
      seenReactionCount: 0,
      seenCommentCount: 0,
      hasUnseenActivity: false,
      postImages: [],
      comments: [],
    },
    ...overrides,
  };
}

test('buildPromoteDripSlots groups 4 images per post, flags collisions, and skips occupied dates when requested', () => {
  const nowMs = new Date(2026, 11, 26, 10, 0, 0).getTime(); // Dec 26 2026 10:00 local
  const imageIds = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];

  const slots = buildPromoteDripSlots({
    imageIds,
    imagesPerPost: 4,
    startDate: '2026-12-27',
    timeOfDay: '18:00',
    cadenceMode: 'interval',
    intervalDays: 2,
    weekdays: [1, 3, 5],
    maxPostsPerDay: 1,
    skipOccupiedDays: false,
    occupiedDayKeys: ['2026-12-29'],
    titleTemplate: '{model} — Set {n}/{total}',
    modelName: 'Bridgette Krea2',
    detail: 'Trigger word: bridgette',
    tags: ['lora', 'portrait'],
    nowMs,
  });

  assert.equal(slots.length, 3);
  assert.deepEqual(slots[0].imageIds, [1, 2, 3, 4]);
  assert.deepEqual(slots[1].imageIds, [5, 6, 7, 8]);
  assert.deepEqual(slots[2].imageIds, [9, 10]);
  assert.equal(slots[0].title, 'Bridgette Krea2 — Set 1/3');
  assert.equal(slots[0].localDayKey, '2026-12-27');
  assert.equal(slots[0].hasDateCollision, false);
  assert.equal(slots[1].localDayKey, '2026-12-29');
  assert.equal(slots[1].hasDateCollision, true);
  assert.equal(slots[2].localDayKey, '2026-12-31');

  // With skipOccupiedDays enabled, Dec 29 is skipped automatically
  const skippedSlots = buildPromoteDripSlots({
    imageIds,
    imagesPerPost: 4,
    startDate: '2026-12-27',
    timeOfDay: '18:00',
    cadenceMode: 'interval',
    intervalDays: 2,
    weekdays: [1, 3, 5],
    maxPostsPerDay: 1,
    skipOccupiedDays: true,
    occupiedDayKeys: ['2026-12-29'],
    titleTemplate: '{model} — Set {n}',
    modelName: 'Bridgette Krea2',
    detail: '',
    tags: [],
    nowMs,
  });
  assert.equal(skippedSlots.length, 3);
  assert.equal(skippedSlots.some((s) => s.localDayKey === '2026-12-29'), false);
  assert.equal(skippedSlots.every((s) => !s.hasDateCollision), true);
  assert.equal(renderPromotePostTitle('', 'Test', 2, 5), 'Test — Set 2');
});

test('startPromoteBatchJob keeps scan-flagged post as Draft and continues scheduling remaining posts', async () => {
  resetPromoteBatchJobsForTests();
  const baseMs = Date.now() + 2 * 86_400_000;
  let callIndex = 0;

  const job = startPromoteBatchJob(
    {
      modelVersionId: 55501,
      modelName: 'Bridgette LoRA',
      targetDomain: 'civitai.com',
      posts: [
        {
          slotIndex: 0,
          imageIds: [11, 12, 13, 14],
          scheduledAt: new Date(baseMs).toISOString(),
          title: 'Bridgette — Set 1',
          detail: '',
          tags: ['portrait'],
        },
        {
          slotIndex: 1,
          imageIds: [15, 16, 17, 18],
          scheduledAt: new Date(baseMs + 86_400_000).toISOString(),
          title: 'Bridgette — Set 2',
          detail: '',
          tags: ['portrait'],
        },
        {
          slotIndex: 2,
          imageIds: [19, 20, 21, 22],
          scheduledAt: new Date(baseMs + 2 * 86_400_000).toISOString(),
          title: 'Bridgette — Set 3',
          detail: '',
          tags: ['portrait'],
        },
      ],
    },
    {
      skipApiKeyCheck: true,
      pacingDelayMs: 5,
      sharePostFn: async (_anchor, req) => {
        const idx = callIndex++;
        assert.equal(req.modelVersionId, 55501);
        if (idx === 1) {
          // Simulate Civitai scan flag on Post 2 -> saved as private Draft
          return makeFakeShareResponse({
            postId: 9002,
            publishMode: 'draft',
            publishFailed: true,
            publishWarning: 'Civitai flagged image #16 during scanning; kept as private Draft.',
          });
        }
        return makeFakeShareResponse({ postId: 9001 + idx });
      },
    }
  );

  const finished = await waitForJobDone(job.jobId);
  assert.ok(finished);
  assert.equal(finished.status, 'completed_with_warnings');
  assert.equal(finished.scheduledCount, 2);
  assert.equal(finished.draftFallbackCount, 1);
  assert.equal(finished.failedCount, 0);
  assert.equal(finished.posts[0].status, 'scheduled');
  assert.equal(finished.posts[1].status, 'draft_fallback');
  assert.equal(finished.posts[1].draftUrl, 'https://civitai.com/posts/9002/edit');
  assert.match(finished.posts[1].warning || '', /flagged/i);
  assert.equal(finished.posts[2].status, 'scheduled');
});

test('startPromoteBatchJob supports cancelling remaining posts cleanly and validates bounds', async () => {
  resetPromoteBatchJobsForTests();
  const futureIso = new Date(Date.now() + 86_400_000).toISOString();

  // Invalid bounds throw CivitaiPromoteBatchError
  assert.throws(
    () =>
      startPromoteBatchJob(
        {
          modelVersionId: 0,
          modelName: 'Invalid',
          targetDomain: 'civitai.com',
          posts: [{ slotIndex: 0, imageIds: [1], scheduledAt: futureIso, title: 'T', detail: '', tags: [] }],
        },
        { skipApiKeyCheck: true }
      ),
    CivitaiPromoteBatchError
  );

  let createdJobId = '';
  const job = startPromoteBatchJob(
    {
      modelVersionId: 777,
      modelName: 'Cancel Test LoRA',
      targetDomain: 'civitai.red',
      posts: [
        { slotIndex: 0, imageIds: [1, 2], scheduledAt: futureIso, title: 'Set 1', detail: '', tags: [] },
        {
          slotIndex: 1,
          imageIds: [3, 4],
          scheduledAt: new Date(Date.now() + 2 * 86_400_000).toISOString(),
          title: 'Set 2',
          detail: '',
          tags: [],
        },
      ],
    },
    {
      skipApiKeyCheck: true,
      pacingDelayMs: 40,
      sharePostFn: async () => {
        // Cancel remaining posts while post 1 is uploading
        if (createdJobId) cancelPromoteBatchJob(createdJobId);
        return makeFakeShareResponse({ postId: 9100, domain: 'civitai.red' });
      },
    }
  );
  createdJobId = job.jobId;
  cancelPromoteBatchJob(job.jobId);

  const finished = await waitForJobDone(job.jobId);
  assert.ok(finished);
  assert.equal(finished.status, 'cancelled');
  assert.equal(finished.scheduledCount, 1);
  assert.equal(finished.cancelledCount, 1);
  assert.equal(finished.posts[0].publishedUrl, 'https://civitai.red/posts/9100');
  assert.equal(finished.posts[1].status, 'cancelled');
});
