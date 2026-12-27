import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ARTICLE_DRAFT_TIMEOUT_MS,
  markdownToArticleHtml,
  parseAdvisorArticleOutput,
  selectBudgetedChatTurns,
} from '../src/server/services/civitai/analytics/civitaiAdvisorArticleDraftService.ts';

describe('Civitai Advisor Article Draft Service', () => {
  it('uses a 4-minute timeout for long local LLM article drafts', () => {
    assert.equal(ARTICLE_DRAFT_TIMEOUT_MS, 240_000);
  });

  it('selects newest turns within character budget while keeping focal turn', () => {
    const turns = Array.from({ length: 10 }, (_, idx) => ({
      id: idx + 1,
      question: `Question ${idx + 1}`,
      answer: 'A'.repeat(300),
    }));

    const picked = selectBudgetedChatTurns(turns, 16, 1000);
    assert.ok(picked.length >= 2 && picked.length < 10);
    assert.equal(picked[picked.length - 1].id, 10);
    // Chronological order preserved
    assert.ok(picked[0].id < picked[picked.length - 1].id);
  });

  it('escapes raw HTML while converting Markdown structure safely', () => {
    const html = markdownToArticleHtml(
      [
        '## What Worked',
        'Tested **LoRA v2** with `<script>alert(1)</script>` safely.',
        '- First point with *emphasis*',
        '- Second point',
        '> Quick takeaway quote',
      ].join('\n')
    );

    assert.match(html, /<h2>What Worked<\/h2>/);
    assert.match(html, /<strong>LoRA v2<\/strong>/);
    assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.doesNotMatch(html, /<script>/);
    assert.match(html, /<ul><li>First point with <em>emphasis<\/em><\/li><li>Second point<\/li><\/ul>/);
    assert.match(html, /<blockquote><p>Quick takeaway quote<\/p><\/blockquote>/);
  });

  it('parses fenced JSON with reasoning traces and falls back cleanly on plain Markdown', () => {
    const fromJson = parseAdvisorArticleOutput(
      `<think>planning outline</think>\n\`\`\`json\n${JSON.stringify({
        title: 'Notes on My Nighttime Photo Set',
        tags: ['LoRA', 'Photography', 'lora'],
        bodyMarkdown: '## Reflections\n\nNighttime shots doubled reactions.',
      })}\n\`\`\``
    );
    assert.equal(fromJson.title, 'Notes on My Nighttime Photo Set');
    assert.deepEqual(fromJson.tags, ['lora', 'photography']);
    assert.match(fromJson.contentHtml, /<h2>Reflections<\/h2>/);

    const fromMarkdown = parseAdvisorArticleOutput('# Plain Title\n\nJust a regular paragraph.');
    assert.equal(fromMarkdown.title, 'Plain Title');
    assert.match(fromMarkdown.contentHtml, /<p>Just a regular paragraph\.<\/p>/);
  });
});
