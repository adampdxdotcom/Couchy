import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CivitaiArticleValidationError,
  getCivitaiArticleDetail,
  listMyCivitaiArticles,
  prepareArticleHtmlForEditor,
  restorePreservedBlocks,
  sanitizeArticleHtml,
  upsertCivitaiArticle,
} from '../src/server/services/civitai/articles/civitaiArticlesService.ts';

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

test('prepareArticleHtmlForEditor & restorePreservedBlocks extract previews and losslessly round-trip Civitai media/widgets', () => {
  const uuid = '11111111-2222-3333-4444-555555555555';
  const originalHtml = [
    '<p>Intro paragraph</p>',
    `<div data-type="media" url="${uuid}"></div>`,
    '<figure class="civitai-fig"><img src="https://image.civitai.com/xG1nkqKTMzGDvpLrqFT7WA/pic-2/original=true" alt="Sample" /><figcaption>Nice caption</figcaption></figure>',
    '<div data-youtube-video><iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe></div>',
    '<p>Closing notes</p>',
  ].join('');

  const prepared = prepareArticleHtmlForEditor(originalHtml);
  assert.equal(prepared.preservedBlockCount, 3);
  assert.ok(prepared.editorHtml.includes('data-civitai-preserved-block="1"'));
  assert.ok(prepared.editorHtml.includes(`https://image.civitai.com/xG1nkqKTMzGDvpLrqFT7WA/${uuid}/width=1024`));
  assert.ok(prepared.editorHtml.includes('https://image.civitai.com/xG1nkqKTMzGDvpLrqFT7WA/pic-2/original=true'));
  assert.ok(prepared.editorHtml.includes('YouTube Embed'));
  // Ensure raw iframe is NOT emitted into TipTap editor HTML
  assert.ok(!prepared.editorHtml.includes('<iframe'));

  // Simulate user editing the surrounding text in TipTap while leaving the preserved blocks intact
  const editedEditorHtml = prepared.editorHtml.replace('Intro paragraph', 'Updated intro paragraph');
  const restored = restorePreservedBlocks(editedEditorHtml, prepared.preservedBlocks);

  assert.ok(restored.includes('<p>Updated intro paragraph</p>'));
  assert.ok(restored.includes(`<div data-type="media" url="${uuid}"></div>`));
  assert.ok(restored.includes('<figcaption>Nice caption</figcaption>'));
  assert.ok(restored.includes('https://www.youtube.com/embed/dQw4w9WgXcQ'));
  assert.ok(restored.includes('<p>Closing notes</p>'));
});

test('restorePreservedBlocks re-sanitizes client-supplied block maps against script/untrusted iframe injection', () => {
  const editorHtml =
    '<p>Text</p><div data-civitai-preserved-block="1" data-block-id="blk_1"></div>';
  const maliciousMap = {
    blk_1: '<div data-type="media"><script>evil()</script><iframe src="https://evil.example/x"></iframe><img src="https://image.civitai.com/ok.jpg" onerror="bad()"></div>',
  };
  const restored = restorePreservedBlocks(editorHtml, maliciousMap);
  assert.ok(!/<script/i.test(restored));
  assert.ok(!/<iframe/i.test(restored));
  assert.ok(!/onerror/i.test(restored));
  assert.ok(restored.includes('https://image.civitai.com/ok.jpg'));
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

test('getCivitaiArticleDetail normalizes preserved blocks, attachments, tags, cover image, and stats', async () => {
  const fetchFn: typeof fetch = async (input) => {
    const url = String(input);
    assert.ok(url.includes('article.getById'));
    return makeTrpcResponse({
      id: 305,
      title: 'Krea 2 Portrait Workflow',
      content:
        '<p>Step 1</p><div data-type="media" url="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"></div><script>bad()</script>',
      status: 'Published',
      publishedAt: '2026-11-10T08:00:00.000Z',
      nsfw: false,
      coverImage: { url: 'cover-uuid-305', width: 1200, height: 800 },
      attachments: [{ id: 9, url: 'https://civitai.com/files/wf.json', name: 'wf.json', sizeKB: 42 }],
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
  assert.equal(detail.preservedBlockCount, 1);
  assert.ok(detail.content.includes('<p>Step 1</p>'));
  assert.ok(detail.content.includes('data-block-id="blk_1"'));
  assert.ok(!detail.content.includes('<script'));
  assert.equal(detail.attachments.length, 1);
  assert.equal(detail.attachments[0].name, 'wf.json');
  assert.deepEqual(detail.tags, ['comfyui', 'guide']);
  assert.equal(detail.coverImage?.uuid, 'cover-uuid-305');
  assert.equal(detail.stats.reactionCount, 25);
  assert.equal(detail.editUrl, 'https://civitai.com/articles/305/edit');
});

test('upsertCivitaiArticle validates input, restores preserved blocks, keeps attachments & publishedAt', async () => {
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
      content: '<h2>Intro</h2><div data-civitai-preserved-block="1" data-block-id="blk_1"></div><p>Body text</p>',
      preservedBlocks: {
        blk_1: '<div data-type="media" url="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"></div>',
      },
      attachments: [{ id: 12, url: 'https://civitai.com/files/pack.zip', name: 'pack.zip', sizeKB: 512 }],
      publishedAt: '2026-10-05T15:30:00.000Z',
      tags: ['guide', 'Guide', 'lora'],
      nsfw: false,
      existingCoverImage: {
        url: 'https://image.civitai.com/xG1nkqKTMzGDvpLrqFT7WA/abc-uuid/width=512',
        uuid: 'abc-uuid',
        width: 1024,
        height: 768,
      },
      status: 'Published',
    },
    { apiKey: 'test-key', fetchFn }
  );

  assert.equal(saved.ok, true);
  assert.equal(saved.id, 777);
  assert.equal(saved.status, 'Published');
  assert.equal(
    sentBody?.json?.content,
    '<h2>Intro</h2><div data-type="media" url="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"></div><p>Body text</p>'
  );
  assert.equal(sentBody?.json?.attachments?.length, 1);
  assert.equal(sentBody?.json?.publishedAt, '2026-10-05T15:30:00.000Z');
  assert.deepEqual(sentBody?.json?.tags, [{ name: 'guide' }, { name: 'lora' }]);
  assert.equal(sentBody?.json?.cover, 'abc-uuid');
});
