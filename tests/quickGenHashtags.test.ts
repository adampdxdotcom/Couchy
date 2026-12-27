import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_BATCH_TAGS,
  extractHashtagTriggerAtCursor,
  isIgnoredHashtagToken,
  normalizeBatchTags,
  stripHashtagTriggerFromPrompt,
} from '../src/shared/quickGenTagUtils.ts';
import { db, reopenDatabase, runMigrations } from '../src/server/db.ts';
import {
  applyGenerationBatchTagsForItem,
  getBatchTagsByItemId,
  parseBatchTagsJson,
} from '../src/server/services/generation/generationBatchTagsService.ts';
import { copyImageMetadataToDerivedImage } from '../src/server/services/scanner/derivedMetadataService.ts';

test('extractHashtagTriggerAtCursor tracks only the first word attached to # and ignores numbers/hex', () => {
  // Bare # at start or after whitespace opens autocomplete
  assert.deepEqual(extractHashtagTriggerAtCursor('#', 1), { start: 0, end: 1, query: '' });
  assert.deepEqual(extractHashtagTriggerAtCursor('portrait #', 10), {
    start: 9,
    end: 10,
    query: '',
  });

  // Tracks single word directly attached to #
  assert.deepEqual(extractHashtagTriggerAtCursor('neon balcony #cyberpunk', 23), {
    start: 13,
    end: 23,
    query: 'cyberpunk',
  });
  assert.deepEqual(extractHashtagTriggerAtCursor('shot #neon_noir-2', 17), {
    start: 5,
    end: 17,
    query: 'neon_noir-2',
  });

  // Space after #word ends the trigger (tracks only the first word)
  assert.equal(extractHashtagTriggerAtCursor('shot #cyberpunk city', 20), null);
  assert.equal(extractHashtagTriggerAtCursor('shot #cyberpunk ', 16), null);

  // Mid-word # or cursor inside a word does not trigger
  assert.equal(extractHashtagTriggerAtCursor('foo#bar', 7), null);
  assert.equal(extractHashtagTriggerAtCursor('shot #cyberpunk', 10), null);

  // Pure numeric and 6-char hex color codes are ignored
  assert.equal(extractHashtagTriggerAtCursor('pose #1', 7), null);
  assert.equal(extractHashtagTriggerAtCursor('take #42', 8), null);
  assert.equal(extractHashtagTriggerAtCursor('accent #ff00aa', 14), null);
  assert.equal(extractHashtagTriggerAtCursor('bg #ffffff', 10), null);
  assert.equal(isIgnoredHashtagToken('ff00aa'), true);
  assert.equal(isIgnoredHashtagToken('facade'), false);
  assert.deepEqual(extractHashtagTriggerAtCursor('building #facade', 16), {
    start: 9,
    end: 16,
    query: 'facade',
  });
});

test('stripHashtagTriggerFromPrompt cleanly removes #token without awkward spacing', () => {
  assert.deepEqual(stripHashtagTriggerFromPrompt('#cyberpunk', { start: 0, end: 10 }), {
    nextPrompt: '',
    nextCursor: 0,
  });

  assert.deepEqual(
    stripHashtagTriggerFromPrompt('#cyberpunk neon portrait', { start: 0, end: 10 }),
    {
      nextPrompt: 'neon portrait',
      nextCursor: 0,
    }
  );

  assert.deepEqual(
    stripHashtagTriggerFromPrompt('woman on balcony #cyberpunk', { start: 17, end: 27 }),
    {
      nextPrompt: 'woman on balcony ',
      nextCursor: 17,
    }
  );

  assert.deepEqual(
    stripHashtagTriggerFromPrompt('woman #cyberpunk on balcony', { start: 6, end: 16 }),
    {
      nextPrompt: 'woman on balcony',
      nextCursor: 6,
    }
  );
});

test('normalizeBatchTags strips hashes, deduplicates case-insensitively, and enforces cap', () => {
  const normalized = normalizeBatchTags([
    '#Cyberpunk',
    'cyberpunk',
    '  neon-noir  ',
    '#123',
    '#ff00aa',
    '',
    'Editorial',
  ]);
  assert.deepEqual(normalized, ['Cyberpunk', 'neon-noir', 'Editorial']);

  const oversized = Array.from({ length: MAX_BATCH_TAGS + 5 }, (_, i) => `tag_${i}`);
  assert.equal(normalizeBatchTags(oversized).length, MAX_BATCH_TAGS);
});

test('generation batch tags persist via v52 migration, auto-tag outputs, and copy to derived upscales', () => {
  // Use an isolated in-memory SQLite database so workspace data is untouched
  reopenDatabase(':memory:');
  runMigrations();

  // Seed one existing library tag with mixed case
  const existingTagInfo = db
    .prepare('INSERT INTO tags (name, color) VALUES (?, ?)')
    .run('Cyberpunk', '#ec4899');
  const existingTagId = Number(existingTagInfo.lastInsertRowid);

  // Create a generation batch with one existing tag (different casing) + one brand-new tag
  const wf = db.prepare('SELECT id FROM workflows LIMIT 1').get() as { id: number };
  const batchInfo = db
    .prepare(
      `INSERT INTO generation_batches
        (workflow_id, theme_title, mode, total_count, aspect_ratio, megapixels, width, height, tags_json)
       VALUES (?, 'Neon test', 'single', 1, '2:3 (Portrait Photo)', 3.0, 1024, 1536, ?)`
    )
    .run(wf.id, JSON.stringify(['cyberpunk', 'Night-Rain']));
  const batchId = Number(batchInfo.lastInsertRowid);

  const itemInfo = db
    .prepare(
      `INSERT INTO generation_items (batch_id, item_index, prompt, seed, status)
       VALUES (?, 1, 'woman on balcony', '12345', 'submitted')`
    )
    .run(batchId);
  const itemId = Number(itemInfo.lastInsertRowid);

  assert.deepEqual(getBatchTagsByItemId(itemId), ['cyberpunk', 'Night-Rain']);
  assert.deepEqual(parseBatchTagsJson('invalid-json'), []);

  // Insert a base generated image + an upscaled derived image
  const insertImage = db.prepare(
    `INSERT INTO images (filename, relative_path, content_hash, file_size, file_mtime, width, height)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  const baseImageId = Number(
    insertImage.run('gen_001.png', 'gen_001.png', 'hash_base_001', 102400, Date.now(), 1024, 1536)
      .lastInsertRowid
  );
  const upscaledImageId = Number(
    insertImage.run('gen_001_up.png', 'gen_001_up.png', 'hash_up_001', 204800, Date.now(), 2048, 3072)
      .lastInsertRowid
  );

  // Apply batch tags on image arrival
  const result = applyGenerationBatchTagsForItem(itemId, [baseImageId]);
  assert.equal(result.appliedCount, 2);
  assert.deepEqual(result.createdTags, ['night-rain']);

  // Existing tag was reused without creating a duplicate
  const allTags = db.prepare('SELECT id, name FROM tags ORDER BY id ASC').all() as Array<{
    id: number;
    name: string;
  }>;
  assert.equal(allTags.length, 2);
  assert.equal(allTags[0].id, existingTagId);
  assert.equal(allTags[0].name, 'Cyberpunk');
  assert.equal(allTags[1].name, 'night-rain');

  // Re-applying is idempotent
  const repeat = applyGenerationBatchTagsForItem(itemId, [baseImageId]);
  assert.equal(repeat.appliedCount, 0);
  assert.deepEqual(repeat.createdTags, []);

  // Copying metadata to derived upscaled image also inherits image_tags
  copyImageMetadataToDerivedImage(baseImageId, upscaledImageId);
  const upscaledTags = db
    .prepare(
      `SELECT t.name
       FROM image_tags it
       JOIN tags t ON t.id = it.tag_id
       WHERE it.image_content_hash = ?
       ORDER BY t.name ASC`
    )
    .all('hash_up_001') as Array<{ name: string }>;
  assert.deepEqual(
    upscaledTags.map((t) => t.name),
    ['Cyberpunk', 'night-rain']
  );
});
