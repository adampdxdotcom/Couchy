import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CivitaiArticleValidationError,
  getCivitaiArticleDetail,
  listMyCivitaiArticles,
  sanitizeArticleHtml,
  upsertCivitaiArticle,
} from '../src/server/services/civitai/civitaiArticlesService.ts';

function makeTrpcResponse(payload: unknown) {
  return new Response(JSON.stringify({ result: { data: { json: payload } } }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('sanitizeArticleHtml strips active scripts/handlers/unsafe URLs while preserving TipTap formatting and https images', () => {
  const dirty = [
    '<h2>Guide</h2>',
    '<script>alert(1)</script>',
    '<iframe src="https://evil.example"></iframe>',
    '<p onclick="steal()"><strong>Hello</strong> <a href="javascript:alert(2)">bad</a> <a href="https://civitai.com">ok</a></p>',
    '<img src="https://image.civitai.com/xG1nkqKTMzGDvpLrqFT7WA/abc/original=true" onerror="boom()" alt="demo">',
    '<img src="data:image/png;base64,AAAA" alt="blocked">',
  ].join('');

  const clean = sanitizeArticleHtml(dirty);
  assert.ok(clean.includes('<h2>Guide</h2>'));
  assert.ok(clean.includes('<strong>Hello</strong>'));
  assert.ok(clean.includes('href="https://civitai.com"'));
  assert.ok(clean.includes('https://image.civitai.com/xG1nkqKTMzGDvpLrqFT7WA/abc/original=true'));
  assert.ok(!/<script/i.test(clean));
  assert.ok(!/<iframe/i.test(clean));
  assert.ok(!/onclick|onerror/i.test(clean));
  assert.ok(!/javascript:/i.test(clean));
  assert.ok(!/data:image/i.test(clean));
});

test('listMyCivitaiArticles merges drafts and published articles, deduplicating by ID with drafts first', async () => {
  const calls: string[] = [];
  const fetchFn: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    if (url.includes('article.getMyDraftArticles')) {
      return makeTrpcResponse({
        items: [
          {
            id: 201,
            title: 'WIP Character LoRA Guide',
            status: 'Draft',
            cover: 'uuid-draft-1',
            stats: { viewCountAllTime: 0, likeCountAllTime: 0 },
          },
        ],
      });
    }
    if (url.includes('article.getInfinite')) {
      return makeTrpcResponse({
        items: [
          {
            id: 201,
            title: 'Duplicate Draft Entry',
            status: 'Draft',
          },
          {
            id: 150,
            title: 'Published Lighting Tips',
            publishedAt: '2026-10-01T12:00:00.000Z',
            coverImage: { url: 'uuid-pub-1', width: 1024, height: 768 },
            stats: {
              viewCountAllTime: 1240,
              likeCountAllTime: 30,
              heartCountAllTime: 12,
              commentCountAllTime: 5,
              collectedCountAllTime: 18,
              tippedAmountCountAllTime: 500,
            },
          },
        ],
      });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  const res = await listMyCivitaiArticles({
    apiKey: 'test-key',
    fetchFn,
    whoAmIFn: async () => ({ username: 'tester' }),
  });

  assert.equal(res.hasCivitaiKey, true);
  assert.equal(res.username, 'tester');
  assert.equal(res.items.length, 2);
  assert.equal(res.items[0].id, 201);
  assert.equal(res.items[0].status, 'Draft');
  assert.equal(res.items[1].id, 150);
  assert.equal(res.items[1].status, 'Published');
  assert.equal(res.items[1].stats.viewCount, 1240);
  assert.equal(res.items[1].stats.reactionCount, 42);
  assert.equal(res.items[1].stats.tippedAmountCount, 500);
  assert.ok(calls.some((u) => u.includes('article.getMyDraftArticles')));
  assert.ok(calls.some((u) => u.includes('article.getInfinite')));
});

test('getCivitaiArticleDetail normalizes sanitized content, tags, cover image, and stats', async () => {
  const fetchFn: typeof fetch = async (input) => {
    const url = String(input);
    assert.ok(url.includes('article.getById'));
    return makeTrpcResponse({
      id: 305,
      title: 'Krea 2 Portrait Workflow',
      content: '<p>Step 1</p><script>bad()</script>',
      status: 'Published',
      publishedAt: '2026-11-10T08:00:00.000Z',
      nsfw: false,
      coverImage: { url: 'cover-uuid-305', width: 1200, height: 800 },
      tags: [{ name: 'comfyui' }, { tag: { name: 'guide' } }],
      stats: {
        viewCountAllTime: 850,
        likeCountAllTime: 10,
        heartCountAllTime: 15,
        commentCountAllTime: 4,
        collectedCountAllTime: 9,
        tippedAmountCountAllTime: 250,
      },
    });
  };

  const detail = await getCivitaiArticleDetail(305, { apiKey: 'test-key', fetchFn });
  assert.equal(detail.id, 305);
  assert.equal(detail.title, 'Krea 2 Portrait Workflow');
  assert.equal(detail.content, '<p>Step 1</p>');
  assert.deepEqual(detail.tags, ['comfyui', 'guide']);
  assert.equal(detail.coverImage?.uuid, 'cover-uuid-305');
  assert.equal(detail.stats.reactionCount, 25);
  assert.equal(detail.editUrl, 'https://civitai.com/articles/305/edit');
});

test('upsertCivitaiArticle validates input, preserves existing cover, and defaults safely to Draft', async () => {
  await assert.rejects(
    () =>
      upsertCivitaiArticle(
        { title: '   ', content: '<p>Body</p>', status: 'Draft' },
        { apiKey: 'test-key' }
      ),
    CivitaiArticleValidationError
  );

  let sentBody: any = null;
  const fetchFn: typeof fetch = async (input, init) => {
    assert.ok(String(input).includes('article.upsert'));
    sentBody = JSON.parse(String(init?.body || '{}'));
    return makeTrpcResponse({ id: 777 });
  };

  const saved = await upsertCivitaiArticle(
    {
      id: 777,
      title: 'Updated Article Title',
      content: '<h2>Intro</h2><p>Body text</p><script>x()</script>',
      tags: ['guide', 'Guide', 'lora'],
      nsfw: false,
      existingCoverImage: {
        url: 'https://image.civitai.com/xG1nkqKTMzGDvpLrqFT7WA/abc-uuid/width=512',
        uuid: 'abc-uuid',
        width: 1024,
        height: 768,
      },
      status: 'Draft',
    },
    { apiKey: 'test-key', fetchFn }
  );

  assert.equal(saved.ok, true);
  assert.equal(saved.id, 777);
  assert.equal(saved.status, 'Draft');
  assert.equal(saved.url, 'https://civitai.com/articles/777');
  assert.equal(sentBody?.json?.id, 777);
  assert.equal(sentBody?.json?.status, 'Draft');
  assert.equal(sentBody?.json?.content, '<h2>Intro</h2><p>Body text</p>');
  assert.deepEqual(sentBody?.json?.tags, [{ name: 'guide' }, { name: 'lora' }]);
  assert.equal(sentBody?.json?.cover, 'abc-uuid');
  assert.equal(sentBody?.json?.coverImage?.url, 'abc-uuid');
  assert.equal(sentBody?.json?.publishedAt, undefined);
});
