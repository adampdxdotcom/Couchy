import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  deriveFilenameStemTrigger,
  extractTriggerWordFromSafetensorsMeta,
  readSafetensorsMetadataHeader,
} from '../src/server/services/loraTriggerExtractor.ts';

function writeMockSafetensorsFile(filePath: string, metadata: Record<string, string>) {
  const headerJson = JSON.stringify({ __metadata__: metadata });
  const headerBuf = Buffer.from(headerJson, 'utf8');
  const lenBuf = Buffer.alloc(8);
  lenBuf.writeBigUInt64LE(BigInt(headerBuf.length), 0);
  fs.writeFileSync(filePath, Buffer.concat([lenBuf, headerBuf]));
}

describe('loraTriggerExtractor', () => {
  it('prefers explicit modelspec.trigger_phrase over ss_tag_frequency', () => {
    const trigger = extractTriggerWordFromSafetensorsMeta({
      'modelspec.trigger_phrase': 'xbilliex, portrait style',
      ss_tag_frequency: JSON.stringify({ '10_other': { other_tok: 50 } }),
    });
    assert.equal(trigger, 'xbilliex');
  });

  it('extracts top non-generic tag from Kohya ss_tag_frequency and skips generic caption words', () => {
    const trigger = extractTriggerWordFromSafetensorsMeta({
      ss_tag_frequency: JSON.stringify({
        '10_character': {
          '1girl': 100,
          solo: 100,
          'looking at viewer': 95,
          elena_v: 80,
          blue_jacket: 25,
        },
      }),
    });
    assert.equal(trigger, 'elena_v');
  });

  it('falls back to Kohya repeat-folder key when caption tags are all generic', () => {
    const trigger = extractTriggerWordFromSafetensorsMeta({
      ss_tag_frequency: JSON.stringify({
        '15_xbilliex': {
          woman: 40,
          portrait: 40,
        },
      }),
    });
    assert.equal(trigger, 'xbilliex');
  });

  it('reads __metadata__ cleanly from a .safetensors binary header on disk', () => {
    const tmpFile = path.join(os.tmpdir(), `couchy-trigger-test-${Date.now()}.safetensors`);
    try {
      writeMockSafetensorsFile(tmpFile, { 'modelspec.trigger_phrase': 'xmelx' });
      const meta = readSafetensorsMetadataHeader(tmpFile);
      assert.equal(extractTriggerWordFromSafetensorsMeta(meta), 'xmelx');
    } finally {
      if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
    }
  });

  it('derives clean filename stem trigger fallback', () => {
    assert.equal(deriveFilenameStemTrigger('characters/xbilliex.safetensors'), 'xbilliex');
    assert.equal(deriveFilenameStemTrigger('chars\\elena_v2.pt'), 'elena_v2');
  });
});
