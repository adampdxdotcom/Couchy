import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';

let ctx: TempDbContext;
let appConfig: typeof import('../src/server/config.ts').appConfig;
let deleteCivitaiPost: typeof import('../src/server/services/civitai/sharing/civitaiPostDeleteService.ts').deleteCivitaiPost;
let CivitaiPostDeleteValidationError: typeof import('../src/server/services/civitai/sharing/civitaiPostDeleteService.ts').CivitaiPostDeleteValidationError;
let configureScheduledBackups: typeof import('../src/server/services/backupService.ts').configureScheduledBackups;

let origApiKey = '';

function insertImage(filename: string, hash: string): number {
  const info = ctx.db
    .prepare(
      `INSERT INTO images
        (relative_path, filename, content_hash, file_size, file_mtime, width, height, format, is_missing, is_uploaded_reference)
       VALUES (?, ?, ?, 1024, datetime('now'), 64, 64, 'png', 0, 0)`
    )
    .run(filename, filename, hash);
  return Number(info.lastInsertRowid);
}

before(async () => {
  ctx = await initTempDb('couchy-civitai-post-delete-test');
  ({ appConfig } = await import('../src/server/config.ts'));
  ({ deleteCivitaiPost, CivitaiPostDeleteValidationError } = await import(
    '../src/server/services/civitai/sharing/civitaiPostDeleteService.ts'
  ));
  ({ configureScheduledBackups } = await import('../src/server/services/backupService.ts'));

  origApiKey = appConfig.civitaiApiKey;
  appConfig.civitaiApiKey = 'test-civitai-api-key';
});

after(() => {
  configureScheduledBackups(0);
  if (appConfig) appConfig.civitaiApiKey = origApiKey;
  ctx?.cleanup();
});

describe('Civitai Post Delete Service', () => {
  it('deletes a scheduled post via civitai.red and removes linked SQLite rows while keeping local images', async () => {
    const img1 = insertImage('del_1.png', 'del_hash_1');
    const img2 = insertImage('del_2.png', 'del_hash_2');
    const postId = 444101;
    const futureIso = new Date(Date.now() + 3600_000).toISOString();

    ctx.db
      .prepare(
        `INSERT INTO image_civitai_drafts
          (image_id, image_content_hash, civitai_post_id, draft_url, title, upload_mode, status, scheduled_at)
         VALUES (?, 'del_hash_1', ?, 'https://civitai.red/posts/444101/edit', 'Holiday Set', 'original_png', 'scheduled', ?),
                (?, 'del_hash_2', ?, 'https://civitai.red/posts/444101/edit', 'Holiday Set', 'original_png', 'scheduled', ?)`
      )
      .run(img1, postId, futureIso, img2, postId, futureIso);

    const calls: Array<{ url: string; body: any }> = [];
    const mockFetch: typeof fetch = async (url, init) => {
      const body = JSON.parse(String(init?.body || '{}'));
      calls.push({ url: String(url), body });
      return new Response(JSON.stringify({ result: { data: { json: { id: postId } } } }), {
        status: 200,
      });
    };

    const res = await deleteCivitaiPost(postId, { fetchFn: mockFetch });
    assert.equal(res.ok, true);
    assert.equal(res.postId, postId);
    assert.equal(res.removedLocalRows, 2);
    assert.equal(res.alreadyDeletedRemotely, false);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://civitai.red/api/trpc/post.delete');
    assert.deepEqual(calls[0].body, { json: { id: postId } });

    const remainingDrafts = ctx.db
      .prepare(`SELECT COUNT(*) AS cnt FROM image_civitai_drafts WHERE civitai_post_id = ?`)
      .get(postId) as { cnt: number };
    assert.equal(remainingDrafts.cnt, 0);

    const remainingImages = ctx.db
      .prepare(`SELECT COUNT(*) AS cnt FROM images WHERE id IN (?, ?)`)
      .get(img1, img2) as { cnt: number };
    assert.equal(remainingImages.cnt, 2, 'Local gallery images must remain untouched');
  });

  it('falls back to civitai.com on transient .red error and cleans up orphaned rows on 404', async () => {
    const img3 = insertImage('del_3.png', 'del_hash_3');
    const postId = 444202;
    ctx.db
      .prepare(
        `INSERT INTO image_civitai_drafts
          (image_id, image_content_hash, civitai_post_id, draft_url, title, upload_mode, status)
         VALUES (?, 'del_hash_3', ?, 'https://civitai.com/posts/444202/edit', 'Fallback', 'original_png', 'draft')`
      )
      .run(img3, postId);

    const urls: string[] = [];
    const fallbackFetch: typeof fetch = async (url) => {
      const urlStr = String(url);
      urls.push(urlStr);
      if (urlStr.startsWith('https://civitai.red/')) {
        return new Response(JSON.stringify({ error: { message: 'Service unavailable' } }), { status: 503 });
      }
      return new Response(JSON.stringify({ error: { message: 'Post not found' } }), { status: 404 });
    };

    const res = await deleteCivitaiPost(postId, { fetchFn: fallbackFetch });
    assert.equal(res.ok, true);
    assert.equal(res.alreadyDeletedRemotely, true);
    assert.equal(res.removedLocalRows, 1);
    assert.deepEqual(urls, [
      'https://civitai.red/api/trpc/post.delete',
      'https://civitai.com/api/trpc/post.delete',
    ]);

    await assert.rejects(
      () => deleteCivitaiPost(0, { fetchFn: fallbackFetch }),
      (err: unknown) => err instanceof CivitaiPostDeleteValidationError
    );
  });
});
