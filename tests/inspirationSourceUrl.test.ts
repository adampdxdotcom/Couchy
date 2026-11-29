import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';
import { normalizeHttpUrl } from '../src/shared/utils.ts';

let ctx: TempDbContext;
let appConfig: typeof import('../src/server/config.ts').appConfig;
let indexUploadedInspirationImage: typeof import('../src/server/services/scanner/scannerMediaUtils.ts').indexUploadedInspirationImage;
let enrichSingleImageWithSeries: typeof import('../src/server/services/seriesService.ts').enrichSingleImageWithSeries;
let collapseSeriesInGalleryPool: typeof import('../src/server/services/seriesService.ts').collapseSeriesInGalleryPool;

describe('Inspiration source URL persistence and series exposure', () => {
  before(async () => {
    ctx = await initTempDb('couchy-inspo-url-');
    ({ appConfig } = await import('../src/server/config.ts'));
    ({ indexUploadedInspirationImage } = await import(
      '../src/server/services/scanner/scannerMediaUtils.ts'
    ));
    ({ enrichSingleImageWithSeries, collapseSeriesInGalleryPool } = await import(
      '../src/server/services/seriesService.ts'
    ));
  });

  after(() => {
    ctx.cleanup();
  });

  it('normalizes valid http(s) URLs and rejects unsafe schemes', () => {
    assert.equal(
      normalizeHttpUrl(' https://civitai.com/images/123456 '),
      'https://civitai.com/images/123456'
    );
    assert.equal(normalizeHttpUrl('http://example.com/ref.jpg'), 'http://example.com/ref.jpg');
    assert.equal(normalizeHttpUrl('javascript:alert(1)'), null);
    assert.equal(normalizeHttpUrl('file:///etc/passwd'), null);
    assert.equal(normalizeHttpUrl('not-a-url'), null);
    assert.equal(normalizeHttpUrl(null), null);
  });

  it('stores Civitai sourceUrl on uploaded inspiration images and exposes it on series items', async () => {
    fs.mkdirSync(appConfig.uploadedImagesDir, { recursive: true });
    const filename = 'civitai-1mp-test-source-url.jpg';
    const filePath = path.join(appConfig.uploadedImagesDir, filename);
    const jpegBuf = await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 40, g: 120, b: 200 } },
    })
      .jpeg()
      .toBuffer();
    fs.writeFileSync(filePath, jpegBuf);

    const sourceUrl = 'https://civitai.com/images/98765432';
    const inspoId = await indexUploadedInspirationImage(filename, 'test prompt', sourceUrl);
    assert.ok(inspoId, 'Expected uploaded inspiration image to be indexed');

    // Insert a generated step #1 in the same series
    const genImgId = Number(
      ctx.db
        .prepare(
          `INSERT INTO images (content_hash, relative_path, filename, file_size, width, height, format, file_mtime, is_missing)
           VALUES ('genhash000001', 'gen_1.png', 'gen_1.png', 1024, 1024, 1536, 'PNG', '2026-11-29T00:00:00Z', 0)`
        )
        .run().lastInsertRowid
    );
    ctx.db
      .prepare(
        `INSERT INTO image_metadata (image_id, positive_prompt, missing_fields_json, provenance_json, raw_metadata_json)
         VALUES (?, 'generated', '[]', '{"sourceUrl":"https://should-not-leak.example"}', '{}')`
      )
      .run(genImgId);

    const seriesId = Number(
      ctx.db
        .prepare(`INSERT INTO image_series (poster_image_id, series_kind) VALUES (?, 'iterative')`)
        .run(genImgId).lastInsertRowid
    );
    ctx.db
      .prepare(`INSERT INTO image_series_items (series_id, image_id, step_order) VALUES (?, ?, 0)`)
      .run(seriesId, inspoId);
    ctx.db
      .prepare(`INSERT INTO image_series_items (series_id, image_id, step_order) VALUES (?, ?, 1)`)
      .run(seriesId, genImgId);

    const stubRecord = {
      id: genImgId,
      contentHash: 'genhash000001',
      relativePath: 'gen_1.png',
      filename: 'gen_1.png',
      fileSize: 1024,
      width: 1024,
      height: 1536,
      format: 'PNG',
      createdAt: '2026-11-29T00:00:00Z',
      fileMtime: '2026-11-29T00:00:00Z',
      isMissing: false,
      thumbnailUrl: `/api/images/${genImgId}/thumbnail`,
      originalUrl: `/api/images/${genImgId}/file`,
      dependencyStatus: 'ready',
      rating: 0,
      isFavorite: false,
      isRejected: false,
      isArchived: false,
      notes: '',
      favoritedAt: null,
      positivePrompt: 'generated',
      negativePrompt: null,
      seed: null,
      steps: null,
      cfg: null,
      sampler: null,
      scheduler: null,
      denoise: null,
      batchSize: null,
      checkpointName: null,
      vaeName: null,
      loras: [],
      tags: [],
      collections: [],
    } as any;

    const enriched = enrichSingleImageWithSeries(stubRecord);
    assert.equal(enriched.seriesItems?.length, 2);
    assert.equal(enriched.seriesItems?.[0].isUploadedReference, true);
    assert.equal(enriched.seriesItems?.[0].inspirationSourceUrl, sourceUrl);
    assert.equal(enriched.seriesItems?.[1].isUploadedReference, false);
    assert.equal(enriched.seriesItems?.[1].inspirationSourceUrl, null);

    const collapsed = collapseSeriesInGalleryPool([stubRecord]);
    assert.equal(collapsed.length, 1);
    assert.equal(collapsed[0].seriesItems?.[0].inspirationSourceUrl, sourceUrl);
    assert.equal(collapsed[0].seriesItems?.[1].inspirationSourceUrl, null);
  });

  it('ignores unsafe inspiration URLs when indexing', async () => {
    fs.mkdirSync(appConfig.uploadedImagesDir, { recursive: true });
    const filename = 'civitai-1mp-unsafe-url.jpg';
    const filePath = path.join(appConfig.uploadedImagesDir, filename);
    const jpegBuf = await sharp({
      create: { width: 32, height: 32, channels: 3, background: { r: 10, g: 10, b: 10 } },
    })
      .jpeg()
      .toBuffer();
    fs.writeFileSync(filePath, jpegBuf);

    const inspoId = await indexUploadedInspirationImage(
      filename,
      'unsafe test',
      'javascript:alert(1)'
    );
    assert.ok(inspoId);

    const row = ctx.db
      .prepare('SELECT provenance_json FROM image_metadata WHERE image_id = ?')
      .get(inspoId) as { provenance_json: string };
    const parsed = JSON.parse(row.provenance_json);
    assert.equal(parsed.sourceUrl, undefined);
  });
});
