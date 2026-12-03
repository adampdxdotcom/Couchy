import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CivitaiDraftModelItem } from '../src/shared/civitaiUploadTypes.ts';
import {
  buildMonthGrid,
  extractScheduledReleasesByDay,
  formatSameDayScheduleMessage,
  toLocalDayKey,
} from '../src/components/civitai/civitaiScheduleCalendarUtils.ts';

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
        { key: 'model-1', label: 'Alpha', iso: '', dayKey: '2026-12-10', timeLabel: '2:00 PM' },
      ]),
      'Alpha is also scheduled on that day.'
    );
    assert.equal(
      formatSameDayScheduleMessage([
        { key: 'model-1', label: 'Alpha', iso: '', dayKey: '2026-12-10', timeLabel: '2:00 PM' },
        { key: 'model-2', label: 'Beta', iso: '', dayKey: '2026-12-10', timeLabel: '4:00 PM' },
      ]),
      'Alpha and Beta are also scheduled on that day.'
    );
    assert.equal(
      formatSameDayScheduleMessage([
        { key: 'model-1', label: 'Alpha', iso: '', dayKey: '2026-12-10', timeLabel: '2:00 PM' },
        { key: 'model-2', label: 'Beta', iso: '', dayKey: '2026-12-10', timeLabel: '4:00 PM' },
        { key: 'model-3', label: 'Gamma', iso: '', dayKey: '2026-12-10', timeLabel: '6:00 PM' },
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
});
