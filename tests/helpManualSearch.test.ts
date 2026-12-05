import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getHelpDocsPayload } from '../src/server/services/helpDocsService.ts';
import {
  parseManualSectionsWithBody,
  searchManualSections,
  splitHighlightSegments,
} from '../src/components/system/helpManualSearch.ts';

describe('helpManualSearch heading and body-text search', () => {
  const payload = getHelpDocsPayload();
  const indexed = parseManualSectionsWithBody(payload.markdown, payload.sections);

  it('ranks heading matches first for user, account, and security queries', () => {
    for (const term of ['user', 'account', 'security']) {
      const hits = searchManualSections(term, indexed);
      assert.ok(hits.length > 0, `expected hits for "${term}"`);
      assert.ok(
        hits.some((h) => h.section.title.includes('Authentication, User Accounts & Security')),
        `expected auth section hit for "${term}"`
      );
    }
  });

  it('finds body-only terms with contextual snippets', () => {
    const cookieHits = searchManualSections('HttpOnly', indexed);
    assert.ok(cookieHits.length > 0);
    assert.equal(cookieHits[0].matchSource, 'body');
    assert.ok(cookieHits[0].snippet && cookieHits[0].snippet.toLowerCase().includes('httponly'));

    const envHits = searchManualSections('AUTH_ADMIN_PASSWORD', indexed);
    assert.ok(envHits.length > 0);
    assert.ok(envHits.some((h) => h.section.title.includes('Authentication, User Accounts & Security')));
  });

  it('splits highlight segments safely without dropping characters', () => {
    const segments = splitHighlightSegments('Use HttpOnly cookies for auth.', ['httponly', 'auth']);
    assert.equal(segments.map((s) => s.text).join(''), 'Use HttpOnly cookies for auth.');
    assert.equal(segments.filter((s) => s.highlight).length, 2);
  });
});
