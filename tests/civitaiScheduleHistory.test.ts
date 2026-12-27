import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';
import { extractScheduledReleasesByDay } from '../src/components/civitai/schedule/civitaiScheduleCalendarUtils.ts';
import type {
  CivitaiDraftModelItem,
  CivitaiScheduledImagePostItem,
} from '../src/shared/civitaiUploadTypes.ts';

let ctx: TempDbContext;
let recordCivitaiScheduledEvent: typeof import('../src/server/services/civitai/schedule/civitaiScheduleHistoryService.ts').recordCivitaiScheduledEvent;
let recordScheduledCivitaiPostByPostId: typeof import('../src/server/services/civitai/schedule/civitaiScheduleHistoryService.ts').recordScheduledCivitaiPostByPostId;
let markCivitaiScheduledEventPublished: typeof import('../src/server/services/civitai/schedule/civitaiScheduleHistoryService.ts').markCivitaiScheduledEventPublished;
let deleteCivitaiScheduledEvent: typeof import('../src/server/services/civitai/schedule/civitaiScheduleHistoryService.ts').deleteCivitaiScheduledEvent;
let syncActiveScheduledEventsToHistory: typeof import('../src/server/services/civitai/schedule/civitaiScheduleHistoryService.ts').syncActiveScheduledEventsToHistory;
let listPastScheduledCivitaiEvents: typeof import('../src/server/services/civitai/schedule/civitaiScheduleHistoryService.ts').listPastScheduledCivitaiEvents;
let backfillPublishedCouchyPostsToHistory: typeof import('../src/server/services/civitai/schedule/civitaiScheduleBackfillService.ts').backfillPublishedCouchyPostsToHistory;
let backfillPublishedCouchyModelsToHistory: typeof import('../src/server/services/civitai/schedule/civitaiScheduleBackfillService.ts').backfillPublishedCouchyModelsToHistory;

before(async () => {
  ctx = await initTempDb('couchy-civitai-schedule-history-test');
  ({
    recordCivitaiScheduledEvent,
    recordScheduledCivitaiPostByPostId,
    markCivitaiScheduledEventPublished,
    deleteCivitaiScheduledEvent,
    syncActiveScheduledEventsToHistory,
    listPastScheduledCivitaiEvents,
  } = await import('../src/server/services/civitai/schedule/civitaiScheduleHistoryService.ts'));
  ({ backfillPublishedCouchyPostsToHistory, backfillPublishedCouchyModelsToHistory } =
    await import('../src/server/services/civitai/schedule/civitaiScheduleBackfillService.ts'));
});

after(() => {
  ctx.cleanup();
});

describe('Civitai schedule history & past calendar events', () => {
  it('persists Couchy-scheduled models/posts and transitions elapsed ones to published when they leave active feeds', () => {
    const pastIso = '2026-11-10T18:00:00.000Z';
    const futureIso = '2027-01-15T20:00:00.000Z';
    const nowMs = Date.parse('2026-12-16T20:00:00.000Z');

    const imgId = Number(
      ctx.db
        .prepare(
          `INSERT INTO images (relative_path, filename, content_hash, file_size, file_mtime, width, height, format, is_missing)
           VALUES ('scheduled_shot.png', 'scheduled_shot.png', 'hash-sched-hist-1', 1024, datetime('now'), 512, 512, 'png', 0)`
        )
        .run().lastInsertRowid
    );

    const activeDrafts: CivitaiDraftModelItem[] = [
      {
        id: 101,
        name: 'Past Scheduled LoRA',
        type: 'LORA',
        status: 'Scheduled',
        nsfw: false,
        createdAt: pastIso,
        updatedAt: pastIso,
        publishedAt: pastIso,
        url: 'https://civitai.com/models/101',
        wizardUrl: 'https://civitai.com/models/101/wizard',
        versions: [
          {
            id: 1001,
            name: 'v1.0',
            baseModel: 'Flux.1 D',
            status: 'Scheduled',
            publishedAt: pastIso,
            fileCount: 1,
            hasFiles: true,
          },
        ],
      },
      {
        id: 102,
        name: 'Future Scheduled LoRA',
        type: 'LORA',
        status: 'Scheduled',
        nsfw: false,
        createdAt: futureIso,
        updatedAt: futureIso,
        publishedAt: futureIso,
        url: 'https://civitai.com/models/102',
        wizardUrl: 'https://civitai.com/models/102/wizard',
        versions: [
          {
            id: 1002,
            name: 'v1.0',
            baseModel: 'Flux.1 D',
            status: 'Scheduled',
            publishedAt: futureIso,
            fileCount: 1,
            hasFiles: true,
          },
        ],
      },
    ];

    const activeImages: CivitaiScheduledImagePostItem[] = [
      {
        civitaiPostId: 5001,
        title: 'Past Image Drop',
        scheduledAt: pastIso,
        imageId: imgId,
        imageCount: 2,
        thumbnailUrl: `/api/images/${imgId}/thumbnail`,
        characterName: 'Aria',
        filename: 'scheduled_shot.png',
        draftUrl: 'https://civitai.com/posts/5001/edit',
      },
    ];

    // Snapshot while scheduled
    syncActiveScheduledEventsToHistory(
      { drafts: activeDrafts, scheduledImages: activeImages, nowMs: Date.parse('2026-11-01T00:00:00.000Z') },
      ctx.db
    );

    // Later, Civitai publishes model 101 and post 5001 so they disappear from active scheduled lists
    syncActiveScheduledEventsToHistory(
      { drafts: [activeDrafts[1]], scheduledImages: [], nowMs },
      ctx.db
    );

    const pastEvents = listPastScheduledCivitaiEvents(ctx.db, nowMs);
    assert.equal(pastEvents.length, 2);

    const pastModel = pastEvents.find((e) => e.key === 'model-101');
    const pastPost = pastEvents.find((e) => e.key === 'post-5001');
    assert.ok(pastModel);
    assert.equal(pastModel.status, 'published');
    assert.equal(pastModel.label, 'Past Scheduled LoRA');
    assert.equal(pastModel.publishedUrl, 'https://civitai.com/models/101');

    assert.ok(pastPost);
    assert.equal(pastPost.status, 'published');
    assert.equal(pastPost.thumbnailUrl, `/api/images/${imgId}/thumbnail`);
    assert.equal(pastPost.publishedUrl, 'https://civitai.com/posts/5001');
    assert.equal(pastPost.imageCount, 2);

    // Future model 102 must NOT appear in past events
    assert.equal(
      pastEvents.some((e) => e.key === 'model-102'),
      false
    );
  });

  it('removes reverted drafts and deleted posts, and ignores direct non-scheduled publishes', () => {
    const futureIso = '2027-02-01T15:00:00.000Z';
    recordCivitaiScheduledEvent(
      {
        key: 'model-202',
        kind: 'model',
        label: 'Reverted Model',
        scheduledAt: futureIso,
        status: 'scheduled',
        targetType: 'model',
        modelId: 202,
      },
      ctx.db
    );

    // Reverted back to Draft on Civitai -> removed from schedule history
    syncActiveScheduledEventsToHistory(
      {
        drafts: [
          {
            id: 202,
            name: 'Reverted Model',
            type: 'LORA',
            status: 'Draft',
            nsfw: false,
            createdAt: futureIso,
            updatedAt: futureIso,
            publishedAt: null,
            url: 'https://civitai.com/models/202',
            wizardUrl: 'https://civitai.com/models/202/wizard',
            versions: [],
          },
        ],
        scheduledImages: [],
      },
      ctx.db
    );

    const remaining = ctx.db
      .prepare(`SELECT * FROM civitai_schedule_history WHERE event_key = 'model-202'`)
      .get();
    assert.equal(remaining, undefined);

    // Direct publish of a model that was NEVER scheduled via Couchy is a no-op
    const updated = markCivitaiScheduledEventPublished(
      'model-9999',
      { publishedUrl: 'https://civitai.com/models/9999' },
      ctx.db
    );
    assert.equal(updated, false);

    // Deleting a scheduled post cleans up its schedule history entry
    const imgId = Number(
      ctx.db
        .prepare(
          `INSERT INTO images (relative_path, filename, content_hash, file_size, file_mtime, width, height, format, is_missing)
           VALUES ('del_shot.png', 'del_shot.png', 'hash-sched-del-1', 1024, datetime('now'), 512, 512, 'png', 0)`
        )
        .run().lastInsertRowid
    );
    ctx.db
      .prepare(
        `INSERT INTO image_civitai_drafts (image_id, image_content_hash, civitai_post_id, draft_url, title, upload_mode, status, scheduled_at)
         VALUES (?, 'hash-sched-del-1', 6001, 'https://civitai.com/posts/6001/edit', 'Deleted Post', 'original_png', 'scheduled', ?)`
      )
      .run(imgId, futureIso);

    recordScheduledCivitaiPostByPostId(6001, { scheduledAt: futureIso, status: 'scheduled' }, ctx.db);
    assert.ok(
      ctx.db.prepare(`SELECT 1 FROM civitai_schedule_history WHERE event_key = 'post-6001'`).get()
    );
    deleteCivitaiScheduledEvent('post-6001', ctx.db);
    assert.equal(
      ctx.db.prepare(`SELECT 1 FROM civitai_schedule_history WHERE event_key = 'post-6001'`).get(),
      undefined
    );
  });

  it('merges pastEvents into extractScheduledReleasesByDay only when passed and never duplicates active items', () => {
    const pastIso = '2026-11-12T17:30:00.000Z';
    const futureIso = '2027-03-10T17:30:00.000Z';

    const activeImages: CivitaiScheduledImagePostItem[] = [
      {
        civitaiPostId: 7001,
        title: 'Active Post',
        scheduledAt: futureIso,
        imageId: 1,
        imageCount: 1,
        thumbnailUrl: '/api/images/1/thumbnail',
        characterName: null,
        filename: 'a.png',
      },
    ];

    const pastEvents = [
      {
        key: 'post-7001', // duplicate key of active item -> active wins
        kind: 'image' as const,
        label: 'Stale Copy',
        scheduledAt: pastIso,
        status: 'published' as const,
        civitaiPostId: 7001,
      },
      {
        key: 'model-8001',
        kind: 'model' as const,
        label: 'Published Model',
        scheduledAt: pastIso,
        status: 'published' as const,
        targetType: 'model' as const,
        modelId: 8001,
        publishedUrl: 'https://civitai.com/models/8001',
      },
    ];

    // Sidebar calendar omits pastEvents -> only active post appears
    const sidebarMap = extractScheduledReleasesByDay([], null, activeImages);
    const sidebarEntries = Array.from(sidebarMap.values()).flat();
    assert.equal(sidebarEntries.length, 1);
    assert.equal(sidebarEntries[0].key, 'post-7001');
    assert.equal(Boolean(sidebarEntries[0].isPast), false);

    // Full schedule calendar passes pastEvents -> active + non-duplicate past item with isPast=true
    const fullMap = extractScheduledReleasesByDay([], null, activeImages, pastEvents);
    const fullEntries = Array.from(fullMap.values()).flat();
    assert.equal(fullEntries.length, 2);
    const activeEntry = fullEntries.find((e) => e.key === 'post-7001');
    const pastEntry = fullEntries.find((e) => e.key === 'model-8001');
    assert.ok(activeEntry);
    assert.equal(Boolean(activeEntry.isPast), false);
    assert.ok(pastEntry);
    assert.equal(pastEntry.isPast, true);
    assert.equal(pastEntry.publishedUrl, 'https://civitai.com/models/8001');
  });

  it('backfills past published Couchy posts and Couchy-tracked models once without overwriting existing history', async () => {
    const imgId = Number(
      ctx.db
        .prepare(
          `INSERT INTO images (relative_path, filename, content_hash, file_size, file_mtime, width, height, format, is_missing)
           VALUES ('bf_shot.png', 'bf_shot.png', 'hash-bf-1', 1024, datetime('now'), 512, 512, 'png', 0)`
        )
        .run().lastInsertRowid
    );

    ctx.db
      .prepare(
        `INSERT INTO image_civitai_drafts
           (image_id, image_content_hash, civitai_post_id, draft_url, published_url, title, upload_mode, status, scheduled_at)
         VALUES (?, 'hash-bf-1', 9101, 'https://civitai.com/posts/9101/edit', 'https://civitai.com/posts/9101', 'Backfilled Post', 'original_png', 'published', NULL)`
      )
      .run(imgId);
    ctx.db
      .prepare(
        `INSERT INTO civitai_account_posts
           (civitai_post_id, username, domain, published_url, post_created_at)
         VALUES (9101, 'creator', 'civitai.com', 'https://civitai.com/posts/9101', '2026-10-05T14:00:00.000Z')`
      )
      .run();

    // Seed an own-uploaded model in local SQLite
    ctx.db
      .prepare(
        `INSERT INTO models (name, filename, model_type, civitai_id, civitai_version_id, is_own_civitai_upload)
         VALUES ('Couchy Backfill LoRA', 'bf_lora.safetensors', 'lora', '9201', '92010', 1)`
      )
      .run();

    const postsFirst = backfillPublishedCouchyPostsToHistory(ctx.db);
    assert.equal(postsFirst.ran, true);
    assert.equal(postsFirst.inserted >= 1, true);

    // Second run is a one-time no-op
    const postsSecond = backfillPublishedCouchyPostsToHistory(ctx.db);
    assert.equal(postsSecond.ran, false);
    assert.equal(postsSecond.inserted, 0);

    const nowMs = Date.parse('2026-12-17T00:00:00.000Z');
    const modelsFirst = await backfillPublishedCouchyModelsToHistory({
      targetDb: ctx.db,
      nowMs,
      listUploadsFn: async () => ({
        username: 'creator',
        hasCivitaiKey: true,
        items: [
          {
            civitaiId: '9201',
            name: 'Couchy Backfill LoRA',
            type: 'LORA',
            creatorUsername: 'creator',
            domain: 'civitai.com',
            civitaiUrl: 'https://civitai.com/models/9201',
            previewUrl: null,
            publishedAt: '2026-10-08T16:30:00.000Z',
            stats: {
              downloadCount: 10,
              thumbsUpCount: 5,
              thumbsDownCount: 0,
              commentCount: 0,
              tippedAmountCount: 0,
            },
            versions: [
              {
                versionId: '92010',
                versionName: 'v1.0',
                baseModel: 'Flux.1 D',
                publishedAt: '2026-10-08T16:30:00.000Z',
                civitaiUrl: 'https://civitai.com/models/9201?modelVersionId=92010',
                downloadCount: 10,
                thumbsUpCount: 5,
                thumbsDownCount: 0,
                hashes: [],
                alreadyLinkedModelId: 1,
                alreadyLinkedFilename: 'bf_lora.safetensors',
              },
            ],
          },
          {
            civitaiId: '9202',
            name: 'Untracked External Model',
            type: 'LORA',
            creatorUsername: 'creator',
            domain: 'civitai.com',
            civitaiUrl: 'https://civitai.com/models/9202',
            previewUrl: null,
            publishedAt: '2026-10-09T12:00:00.000Z',
            stats: {
              downloadCount: 1,
              thumbsUpCount: 0,
              thumbsDownCount: 0,
              commentCount: 0,
              tippedAmountCount: 0,
            },
            versions: [
              {
                versionId: '92020',
                versionName: 'v1.0',
                baseModel: 'Flux.1 D',
                publishedAt: '2026-10-09T12:00:00.000Z',
                civitaiUrl: 'https://civitai.com/models/9202?modelVersionId=92020',
                downloadCount: 1,
                thumbsUpCount: 0,
                thumbsDownCount: 0,
                hashes: [],
                alreadyLinkedModelId: null,
                alreadyLinkedFilename: null,
              },
            ],
          },
        ],
      }),
    });

    assert.equal(modelsFirst.ran, true);
    assert.equal(modelsFirst.inserted, 1);

    const past = listPastScheduledCivitaiEvents(ctx.db, nowMs);
    const bfPost = past.find((e) => e.key === 'post-9101');
    const bfModel = past.find((e) => e.key === 'model-9201');
    const untracked = past.find((e) => e.key === 'model-9202');
    assert.ok(bfPost);
    assert.equal(bfPost.scheduledAt, '2026-10-05T14:00:00.000Z');
    assert.equal(bfPost.label, 'Backfilled Post');
    assert.ok(bfModel);
    assert.equal(bfModel.scheduledAt, '2026-10-08T16:30:00.000Z');
    assert.equal(untracked, undefined);
  });
});
