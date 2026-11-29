import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';
import { matchAspectRatioPreset } from '../src/shared/utils.ts';

let ctx: TempDbContext;
let injectGenerationParamsIntoGraph: typeof import('../src/server/services/workflowCompilerService.ts').injectGenerationParamsIntoGraph;
let describeInspectorParamChanges: typeof import('../src/server/services/seriesChatSnapshotUtils.ts').describeInspectorParamChanges;

describe('Inspector Aspect Ratio matching, workflow patching, and stats diffing', () => {
  before(async () => {
    ctx = await initTempDb('couchy-inspector-ar-');
    ({ injectGenerationParamsIntoGraph } = await import(
      '../src/server/services/workflowCompilerService.ts'
    ));
    ({ describeInspectorParamChanges } = await import(
      '../src/server/services/seriesChatSnapshotUtils.ts'
    ));
  });

  after(() => {
    ctx.cleanup();
  });

  it('matches standard aspect ratios within rounding tolerance and returns null for non-standard ratios', () => {
    assert.equal(matchAspectRatioPreset(1024, 1536), '2:3 (Portrait Photo)');
    assert.equal(matchAspectRatioPreset(1408, 2112), '2:3 (Portrait Photo)');
    assert.equal(matchAspectRatioPreset(1920, 1080), '16:9 (Widescreen)');
    assert.equal(matchAspectRatioPreset(1024, 1024), '1:1 (Square)');
    // 5:7 (0.714) is between 2:3 (0.667, diff ~0.069) and 3:4 (0.75, diff ~0.049) — use 5:9 (0.556) vs 9:16 (0.5625) or 1:2 (0.5)
    assert.equal(matchAspectRatioPreset(800, 1600), null);
    assert.equal(matchAspectRatioPreset(0, 1000), null);
  });

  it('patches ResolutionSelector aspect_ratio without touching megapixels, and leaves graph intact when omitted', () => {
    const graph: Record<string, any> = {
      '49': {
        class_type: 'ResolutionSelector',
        inputs: {
          aspect_ratio: '2:3 (Portrait Photo)',
          megapixels: 3.0,
        },
      },
    };

    const untouched = injectGenerationParamsIntoGraph(graph, {});
    assert.equal(untouched, false);
    assert.equal(graph['49'].inputs.aspect_ratio, '2:3 (Portrait Photo)');
    assert.equal(graph['49'].inputs.megapixels, 3.0);

    const modified = injectGenerationParamsIntoGraph(graph, {
      aspectRatio: '16:9 (Widescreen)',
    });
    assert.equal(modified, true);
    assert.equal(graph['49'].inputs.aspect_ratio, '16:9 (Widescreen)');
    assert.equal(graph['49'].inputs.megapixels, 3.0);
  });

  it('recomputes EmptyLatentImage width/height preserving megapixel area when aspectRatio changes', () => {
    const graph: Record<string, any> = {
      '5': {
        class_type: 'EmptySD3LatentImage',
        inputs: {
          width: 1024,
          height: 1536,
          batch_size: 1,
        },
      },
    };

    const modified = injectGenerationParamsIntoGraph(graph, {
      aspectRatio: '16:9 (Widescreen)',
    });
    assert.equal(modified, true);
    assert.ok(graph['5'].inputs.width > graph['5'].inputs.height, 'Expected landscape dimensions');
    const origMp = (1024 * 1536) / 1_000_000;
    const nextMp = (graph['5'].inputs.width * graph['5'].inputs.height) / 1_000_000;
    assert.ok(Math.abs(origMp - nextMp) < 0.25, `Expected MP area preserved (${origMp} vs ${nextMp})`);
  });

  it('logs Aspect Ratio transitions in describeInspectorParamChanges', () => {
    const imgId = Number(
      ctx.db
        .prepare(
          `INSERT INTO images (content_hash, relative_path, filename, file_size, width, height, format, file_mtime, is_missing)
           VALUES ('ar_hash_00001', 'ar_1.png', 'ar_1.png', 1024, 1024, 1536, 'PNG', '2026-11-29T00:00:00Z', 0)`
        )
        .run().lastInsertRowid
    );
    ctx.db
      .prepare(
        `INSERT INTO image_metadata (image_id, positive_prompt, seed, steps, cfg, sampler, scheduler, denoise, batch_size)
         VALUES (?, 'portrait', '12345', 10, 1, 'euler', 'simple', 1, 1)`
      )
      .run(imgId);

    const same = describeInspectorParamChanges(imgId, {
      generationParams: { aspectRatio: '2:3 (Portrait Photo)' },
    });
    assert.deepEqual(same, []);

    const changed = describeInspectorParamChanges(imgId, {
      generationParams: { aspectRatio: '16:9 (Widescreen)' },
    });
    assert.deepEqual(changed, ['Aspect Ratio (2:3 → 16:9)']);
  });
});
