import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import type {
  CivitaiDraftModelItem,
  CivitaiScheduledImagePostItem,
} from '../src/shared/civitaiUploadTypes.ts';
import {
  buildMonthGrid,
  buildRescheduledIsoForDay,
  classifyScheduledDay,
  extractScheduledReleasesByDay,
  formatSameDayScheduleMessage,
  toLocalDayKey,
} from '../src/components/civitai/schedule/civitaiScheduleCalendarUtils.ts';
import { listLocalScheduledCivitaiImagePosts } from '../src/server/services/civitai/schedule/civitaiScheduledImagesService.ts';
import { runMigrations } from '../src/server/db.ts';

function makeLocalIso(year: number, monthIndex: number, day: number, hour: number, minute: number): string {
  return new Date(year, monthIndex, day, hour, minute, 0, 0).toISOString();
}

describe('civitaiScheduleCalendarUtils', () => {
  const sampleDrafts: CivitaiDraftModelItem[] = [
    {
      id: 101,
      name: 'Cyberpunk Portrait LoRA',
      type: 'LORA',
      status: 'Scheduled',
      nsfw: false,
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:00:00.000Z',
      publishedAt: makeLocalIso(2026, 11, 10, 14, 0),
      url: 'https://civitai.com/models/101',
      wizardUrl: 'https://civitai.com/models/101/wizard',
      versions: [],
    },
    {
      id: 102,
      name: 'Draft Only Model',
      type: 'LORA',
      status: 'Draft',
      nsfw: false,
      createdAt: '2026-12-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:00:00.000Z',
      publishedAt: null,
      url: 'https://civitai.com/models/102',
      wizardUrl: 'https://civitai.com/models/102/wizard',
      versions: [],
    },
    {
      id: 103,
      name: 'Studio Lighting',
      type: 'LORA',
      status: 'Published',
      nsfw: false,
      createdAt: '2026-11-01T10:00:00.000Z',
      updatedAt: '2026-12-01T10:00:00.000Z',
      publishedAt: makeLocalIso(2026, 10, 1, 9, 0),
      url: 'https://civitai.com/models/103',
      wizardUrl: 'https://civitai.com/models/103/wizard',
      versions: [
        {
          id: 501,
          name: 'v2.0',
          baseModel: 'Flux.1 D',
          status: 'Scheduled',
          publishedAt: makeLocalIso(2026, 11, 10, 9, 30),
          fileCount: 1,
          hasFiles: true,
        },
        {
          id: 502,
          name: 'v1.0',
          baseModel: 'Flux.1 D',
          status: 'Published',
          publishedAt: makeLocalIso(2026, 10, 1, 9, 0),
          fileCount: 1,
          hasFiles: true,
        },
      ],
    },
  ];

  it('indexes scheduled models and scheduled versions by local calendar day in chronological order', () => {
    const byDay = extractScheduledReleasesByDay(sampleDrafts);
    const dec10 = byDay.get('2026-12-10') ?? [];
    assert.deepEqual(
      dec10.map((e) => e.label),
      ['Studio Lighting (v2.0)', 'Cyberpunk Portrait LoRA']
    );
    assert.equal(byDay.size, 1);
  });

  it('excludes self when rescheduling a model or version', () => {
    const withoutModel = extractScheduledReleasesByDay(sampleDrafts, 'model-101');
    assert.deepEqual(
      withoutModel.get('2026-12-10')?.map((e) => e.label),
      ['Studio Lighting (v2.0)']
    );

    const withoutVersion = extractScheduledReleasesByDay(sampleDrafts, 'version-501');
    assert.deepEqual(
      withoutVersion.get('2026-12-10')?.map((e) => e.label),
      ['Cyberpunk Portrait LoRA']
    );
  });

  it('formats same-day inline messages for 0, 1, 2, and 3+ scheduled releases', () => {
    assert.equal(formatSameDayScheduleMessage([]), null);
    assert.equal(
      formatSameDayScheduleMessage([
        { key: 'model-1', kind: 'model', label: 'Alpha', iso: '', dayKey: '2026-12-10', timeLabel: '2:00 PM' },
      ]),
      'Alpha is also scheduled on that day.'
    );
    assert.equal(
      formatSameDayScheduleMessage([
        { key: 'model-1', kind: 'model', label: 'Alpha', iso: '', dayKey: '2026-12-10', timeLabel: '2:00 PM' },
        { key: 'model-2', kind: 'model', label: 'Beta', iso: '', dayKey: '2026-12-10', timeLabel: '4:00 PM' },
      ]),
      'Alpha and Beta are also scheduled on that day.'
    );
    assert.equal(
      formatSameDayScheduleMessage([
        { key: 'model-1', kind: 'model', label: 'Alpha', iso: '', dayKey: '2026-12-10', timeLabel: '2:00 PM' },
        { key: 'model-2', kind: 'model', label: 'Beta', iso: '', dayKey: '2026-12-10', timeLabel: '4:00 PM' },
        { key: 'model-3', kind: 'model', label: 'Gamma', iso: '', dayKey: '2026-12-10', timeLabel: '6:00 PM' },
      ]),
      'Alpha, Beta and 1 more are also scheduled on that day.'
    );
  });

  it('builds a full Sunday-first grid and marks past vs today accurately', () => {
    const now = new Date(2026, 11, 3, 11, 30, 0, 0);
    const cells = buildMonthGrid(2026, 11, now);
    assert.equal(cells.length % 7, 0);
    const dec2 = cells.find((c) => c.dayKey === toLocalDayKey(new Date(2026, 11, 2)));
    const dec3 = cells.find((c) => c.dayKey === toLocalDayKey(new Date(2026, 11, 3)));
    const dec4 = cells.find((c) => c.dayKey === toLocalDayKey(new Date(2026, 11, 4)));
    assert.equal(dec2?.isPast, true);
    assert.equal(dec3?.isToday, true);
    assert.equal(dec3?.isPast, false);
    assert.equal(dec4?.isPast, false);
  });

  it('extracts scheduled date from modelVersions when top-level publishedAt is null (Civitai getMyDraftModels shape)', () => {
    const civitaiShapeDrafts: CivitaiDraftModelItem[] = [
      {
        id: 201,
        name: 'Scheduled Without Top PublishedAt',
        type: 'LORA',
        status: 'Scheduled',
        nsfw: false,
        createdAt: '2026-12-01T10:00:00.000Z',
        updatedAt: '2026-12-01T10:00:00.000Z',
        publishedAt: null,
        url: 'https://civitai.com/models/201',
        wizardUrl: 'https://civitai.com/models/201/wizard',
        versions: [
          {
            id: 901,
            name: 'v1.0',
            baseModel: 'Krea 2',
            status: 'Scheduled',
            publishedAt: makeLocalIso(2026, 11, 15, 16, 0),
            fileCount: 1,
            hasFiles: true,
          },
        ],
      },
    ];

    const byDay = extractScheduledReleasesByDay(civitaiShapeDrafts);
    assert.deepEqual(
      byDay.get('2026-12-15')?.map((e) => e.label),
      ['Scheduled Without Top PublishedAt']
    );
  });

  it('merges scheduled image posts with models, classifies day colors, and excludes current post-<id>', () => {
    const scheduledImages: CivitaiScheduledImagePostItem[] = [
      {
        civitaiPostId: 777,
        title: 'Neon Portrait Stack',
        scheduledAt: makeLocalIso(2026, 11, 10, 11, 15),
        imageId: 42,
        imageCount: 3,
        thumbnailUrl: '/api/images/42/thumb',
        characterName: 'Violet',
        filename: 'violet_01.png',
      },
      {
        civitaiPostId: 778,
        title: '',
        scheduledAt: makeLocalIso(2026, 11, 12, 18, 0),
        imageId: 43,
        imageCount: 1,
        thumbnailUrl: '/api/images/43/thumb',
        characterName: 'Amanda',
        filename: 'amanda_01.png',
      },
    ];

    const byDay = extractScheduledReleasesByDay(sampleDrafts, null, scheduledImages);
    const dec10 = byDay.get('2026-12-10') ?? [];
    const dec12 = byDay.get('2026-12-12') ?? [];

    assert.equal(classifyScheduledDay([]), 'none');
    assert.equal(classifyScheduledDay(dec10), 'both');
    assert.equal(classifyScheduledDay(dec12), 'image');
    assert.deepEqual(
      dec10.map((e) => e.label),
      ['Studio Lighting (v2.0)', 'Neon Portrait Stack', 'Cyberpunk Portrait LoRA']
    );
    assert.equal(dec10[1]?.thumbnailUrl, '/api/images/42/thumb');
    assert.equal(dec10[1]?.imageCount, 3);
    assert.equal(dec12[0]?.label, 'Amanda');

    // Excluding post-777 leaves Dec 10 model-only
    const withoutPost = extractScheduledReleasesByDay(sampleDrafts, 'post-777', scheduledImages);
    assert.equal(classifyScheduledDay(withoutPost.get('2026-12-10') ?? []), 'model');
  });

  it('groups locally scheduled Civitai image posts against real migrated schema and resolves linked characters', () => {
    const memDb = new Database(':memory:');
    runMigrations(memDb);

    memDb.prepare('INSERT INTO characters (id, name) VALUES (1, ?)').run('Violet');
    const insertImg = memDb.prepare(
      `INSERT INTO images (id, content_hash, relative_path, filename, file_size, file_mtime, is_missing)
       VALUES (?, ?, ?, ?, 1024, '2026-12-10T00:00:00.000Z', ?)`
    );
    insertImg.run(10, 'hash-10', 'stack_1.png', 'stack_1.png', 0);
    insertImg.run(11, 'hash-11', 'stack_2.png', 'stack_2.png', 0);
    insertImg.run(12, 'hash-12', 'draft_only.png', 'draft_only.png', 0);
    insertImg.run(13, 'hash-13', 'missing.png', 'missing.png', 1);

    memDb
      .prepare(
        `INSERT INTO image_characters (image_id, image_content_hash, character_id, status)
         VALUES (10, 'hash-10', 1, 'confirmed')`
      )
      .run();

    const t1 = '2026-12-20T18:00:00.000Z';
    const insertDraft = memDb.prepare(
      `INSERT INTO image_civitai_drafts (image_id, image_content_hash, civitai_post_id, draft_url, title, status, scheduled_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    insertDraft.run(10, 'hash-10', 9001, 'https://civitai.com/posts/9001/edit', 'Holiday Set', 'scheduled', t1);
    insertDraft.run(11, 'hash-11', 9001, 'https://civitai.com/posts/9001/edit', 'Holiday Set', 'scheduled', t1);
    insertDraft.run(12, 'hash-12', 9002, 'https://civitai.com/posts/9002/edit', 'Draft Only', 'draft', t1);
    insertDraft.run(13, 'hash-13', 9003, 'https://civitai.com/posts/9003/edit', 'Missing Image', 'scheduled', t1);

    const results = listLocalScheduledCivitaiImagePosts(memDb);
    memDb.close();

    assert.equal(results.length, 1);
    assert.equal(results[0].civitaiPostId, 9001);
    assert.equal(results[0].imageCount, 2);
    assert.equal(results[0].thumbnailUrl, '/api/images/10/thumbnail');
    assert.equal(results[0].characterName, 'Violet');
    assert.equal(results[0].title, 'Holiday Set');
    assert.equal(results[0].draftUrl, 'https://civitai.com/posts/9001/edit');
  });

  it('preserves local HH:mm time when moving a scheduled item to another calendar day', () => {
    const originalIso = makeLocalIso(2026, 11, 10, 15, 45);
    const movedIso = buildRescheduledIsoForDay(originalIso, '2026-12-18');
    assert.ok(movedIso);
    const moved = new Date(movedIso);
    assert.equal(toLocalDayKey(moved), '2026-12-18');
    assert.equal(moved.getHours(), 15);
    assert.equal(moved.getMinutes(), 45);
    assert.equal(buildRescheduledIsoForDay(originalIso, 'invalid'), null);
  });

  it('attaches actionable model, version, and image post metadata for full calendar editing', () => {
    const scheduledImages: CivitaiScheduledImagePostItem[] = [
      {
        civitaiPostId: 812,
        title: 'Winter Studio',
        scheduledAt: makeLocalIso(2026, 11, 10, 11, 0),
        imageId: 55,
        imageCount: 2,
        thumbnailUrl: '/api/images/55/thumb',
        characterName: 'Donna',
        filename: 'donna_winter.png',
        draftUrl: 'https://civitai.com/posts/812/edit',
      },
    ];

    const byDay = extractScheduledReleasesByDay(sampleDrafts, null, scheduledImages);
    const dec10 = byDay.get('2026-12-10') ?? [];
    const versionEntry = dec10.find((e) => e.key === 'version-501');
    const imageEntry = dec10.find((e) => e.key === 'post-812');
    const modelEntry = dec10.find((e) => e.key === 'model-101');

    assert.equal(versionEntry?.targetType, 'version');
    assert.equal(versionEntry?.modelId, 103);
    assert.equal(versionEntry?.versionId, 501);
    assert.equal(versionEntry?.baseModel, 'Flux.1 D');

    assert.equal(modelEntry?.targetType, 'model');
    assert.equal(modelEntry?.modelId, 101);
    assert.equal(modelEntry?.url, 'https://civitai.com/models/101');

    assert.equal(imageEntry?.civitaiPostId, 812);
    assert.equal(imageEntry?.imageId, 55);
    assert.equal(imageEntry?.draftUrl, 'https://civitai.com/posts/812/edit');
  });
});
