import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';
import { getGalleryCardKey } from '../src/shared/utils.ts';
import { resolveInspectorNavigationTargets } from '../src/components/inspector/inspectorNavigation.ts';
import type { ImageRecord } from '../src/shared/types.ts';

let ctx: TempDbContext;
let attachGeneratedImageToSeries: typeof import('../src/server/services/seriesService.ts').attachGeneratedImageToSeries;
let setExclusiveSeriesFavorite: typeof import('../src/server/services/seriesService.ts').setExclusiveSeriesFavorite;
let queryGalleryImagesPage: typeof import('../src/server/services/galleryQueryService.ts').queryGalleryImagesPage;

let nextSeq = 1;

function insertTestImage(fileMtime: string, prompt = 'test prompt'): { id: number; hash: string } {
  const seq = nextSeq++;
  const hash = `branch_fav_hash_${String(seq).padStart(8, '0')}`;
  const id = Number(
    ctx.db
      .prepare(
        `INSERT INTO images (content_hash, relative_path, filename, file_size, width, height, format, file_mtime, is_missing)
         VALUES (?, ?, ?, 2048, 1024, 1536, 'PNG', ?, 0)`
      )
      .run(hash, `branch_${seq}.png`, `branch_${seq}.png`, fileMtime).lastInsertRowid
  );
  ctx.db
    .prepare(
      `INSERT INTO image_metadata (image_id, positive_prompt, seed, steps, cfg, sampler, scheduler, denoise, batch_size, checkpoint_name)
       VALUES (?, ?, '12345', 20, 5, 'euler', 'simple', 1, 1, 'base_v1.safetensors')`
    )
    .run(id, prompt);
  return { id, hash };
}

function setFavoriteRating(id: number, hash: string, isFavorite: boolean, seriesId?: number | null): void {
  ctx.db
    .prepare('INSERT OR IGNORE INTO ratings (content_hash, image_id) VALUES (?, ?)')
    .run(hash, id);
  ctx.db
    .prepare('UPDATE ratings SET is_favorite = ? WHERE content_hash = ?')
    .run(isFavorite ? 1 : 0, hash);
  setExclusiveSeriesFavorite(id, isFavorite, seriesId);
}

before(async () => {
  ctx = await initTempDb('couchy-branched-stack-favorites-test');
  ({ attachGeneratedImageToSeries, setExclusiveSeriesFavorite } = await import(
    '../src/server/services/seriesService.ts'
  ));
  ({ queryGalleryImagesPage } = await import('../src/server/services/galleryQueryService.ts'));
});

after(() => {
  ctx.cleanup();
});

describe('Branched stack favorites, cover selection, sorting, and card identity', () => {
  it('keeps newly branched stack showing its newest image at the top even when an ancestor is favorited', () => {
    const img1 = insertTestImage('2026-11-01T10:00:00.000Z', 'step 1');
    const img2 = insertTestImage('2026-11-01T10:05:00.000Z', 'step 2');
    const img3 = insertTestImage('2026-11-01T10:10:00.000Z', 'step 3');
    const img4 = insertTestImage('2026-11-01T10:15:00.000Z', 'step 4');

    const origSeriesId = attachGeneratedImageToSeries({
      imageId: img2.id,
      branchFromImageId: img1.id,
    });
    assert.ok(origSeriesId);
    attachGeneratedImageToSeries({ imageId: img3.id, seriesId: origSeriesId });
    attachGeneratedImageToSeries({ imageId: img4.id, seriesId: origSeriesId });

    // Favorite step #2 on the original stack
    setFavoriteRating(img2.id, img2.hash, true, origSeriesId);

    // Add a newer unrelated standalone image to verify sort order
    const unrelated = insertTestImage('2026-11-15T12:00:00.000Z', 'middle date');

    // Branch from step #3 with a brand-new image generated today
    const branchedNew = insertTestImage('2026-11-29T10:00:00.000Z', 'branched fresh shot');
    const branchedSeriesId = attachGeneratedImageToSeries({
      imageId: branchedNew.id,
      seriesId: origSeriesId,
      branchFromImageId: img3.id,
    });
    assert.ok(branchedSeriesId && branchedSeriesId !== origSeriesId);

    const page = queryGalleryImagesPage({ sortBy: 'newest', page: 1, pageSize: 20 });
    const branchedCard = page.items.find((c) => c.seriesId === branchedSeriesId);
    const origCard = page.items.find((c) => c.seriesId === origSeriesId);

    assert.ok(branchedCard, 'Branched stack should appear in gallery');
    assert.ok(origCard, 'Original stack should appear in gallery');

    // Branched stack must show its own newest image (not hijacked by favorited ancestor img2)
    assert.equal(branchedCard.id, branchedNew.id);
    assert.equal(branchedCard.seriesCount, 4);
    assert.equal(branchedCard.fileMtime, '2026-11-29T10:00:00.000Z');

    // Original stack keeps img2 as its hearted cover and sorts using its newest member's timestamp
    assert.equal(origCard.id, img2.id);
    assert.equal(origCard.fileMtime, '2026-11-01T10:15:00.000Z');

    // Gallery order (newest first): branched stack -> unrelated -> original stack
    assert.equal(page.items[0].seriesId, branchedSeriesId);
    assert.equal(page.items[1].id, unrelated.id);
    assert.equal(page.items[2].seriesId, origSeriesId);
  });

  it('allows independent favorites per branched stack without clobbering sibling stacks', () => {
    const a1 = insertTestImage('2026-11-02T01:00:00.000Z', 'a1');
    const a2 = insertTestImage('2026-11-02T02:00:00.000Z', 'a2');
    const a3 = insertTestImage('2026-11-02T03:00:00.000Z', 'a3');
    const b3 = insertTestImage('2026-11-29T11:00:00.000Z', 'b3');

    const seriesA = attachGeneratedImageToSeries({ imageId: a2.id, branchFromImageId: a1.id })!;
    attachGeneratedImageToSeries({ imageId: a3.id, seriesId: seriesA });
    setFavoriteRating(a2.id, a2.hash, true, seriesA);

    const seriesB = attachGeneratedImageToSeries({
      imageId: b3.id,
      seriesId: seriesA,
      branchFromImageId: a2.id,
    })!;

    // Heart b3 inside seriesB: must NOT unheart a2 on seriesA
    setFavoriteRating(b3.id, b3.hash, true, seriesB);

    const rowA = ctx.db.prepare('SELECT poster_image_id FROM image_series WHERE id = ?').get(seriesA) as {
      poster_image_id: number | null;
    };
    const rowB = ctx.db.prepare('SELECT poster_image_id FROM image_series WHERE id = ?').get(seriesB) as {
      poster_image_id: number | null;
    };
    const favA2 = ctx.db
      .prepare('SELECT is_favorite FROM ratings WHERE content_hash = ?')
      .get(a2.hash) as { is_favorite: number };
    const favB3 = ctx.db
      .prepare('SELECT is_favorite FROM ratings WHERE content_hash = ?')
      .get(b3.hash) as { is_favorite: number };

    assert.equal(rowA.poster_image_id, a2.id);
    assert.equal(rowB.poster_image_id, b3.id);
    assert.equal(favA2.is_favorite, 1);
    assert.equal(favB3.is_favorite, 1);

    // Re-hearting a2 scoped to seriesA must NOT hijack seriesB's poster or unheart b3
    setFavoriteRating(a2.id, a2.hash, true, seriesA);
    const rowBAfter = ctx.db
      .prepare('SELECT poster_image_id FROM image_series WHERE id = ?')
      .get(seriesB) as { poster_image_id: number | null };
    const favB3After = ctx.db
      .prepare('SELECT is_favorite FROM ratings WHERE content_hash = ?')
      .get(b3.hash) as { is_favorite: number };
    assert.equal(rowBAfter.poster_image_id, b3.id);
    assert.equal(favB3After.is_favorite, 1);
  });

  it('distinguishes two stacks that explicitly share the same cover image id in card keys and inspector navigation', () => {
    const makeCard = (id: number, seriesId: number): ImageRecord =>
      ({
        id,
        seriesId,
        originalUrl: `/api/images/${id}/file`,
        thumbnailUrl: `/api/images/${id}/thumb`,
        seriesItems: [
          {
            seriesId,
            imageId: id,
            stepOrder: 0,
            filename: `img_${id}.png`,
            thumbnailUrl: `/api/images/${id}/thumb`,
            originalUrl: `/api/images/${id}/file`,
            width: 1024,
            height: 1536,
            isFavorite: true,
            rating: 5,
            createdAt: '2026-11-29T00:00:00Z',
            chatSnapshot: [],
          },
        ],
      }) as unknown as ImageRecord;

    const cardA = makeCard(50, 101);
    const cardB = makeCard(50, 202);
    const cardC = makeCard(99, 303);

    assert.notEqual(getGalleryCardKey(cardA), getGalleryCardKey(cardB));

    const navFromB = resolveInspectorNavigationTargets({
      activeImageId: 50,
      activeSeriesItems: cardB.seriesItems,
      cardImageId: cardB.id,
      cardSeriesId: cardB.seriesId,
      galleryCards: [cardA, cardB, cardC],
    });

    assert.equal(navFromB.prevStackCardId, 50);
    assert.equal(navFromB.prevStackSeriesId, 101);
    assert.equal(navFromB.nextStackCardId, 99);
    assert.equal(navFromB.nextStackSeriesId, 303);
  });
});
