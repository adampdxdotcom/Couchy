import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';

let ctx: TempDbContext;
let attachGeneratedImageToSeries: typeof import('../src/server/services/seriesService.ts').attachGeneratedImageToSeries;
let attachUpscaledImageToSeries: typeof import('../src/server/services/seriesService.ts').attachUpscaledImageToSeries;
let attachGenerationItemOutputToSeries: typeof import('../src/server/services/seriesService.ts').attachGenerationItemOutputToSeries;
let enrichSingleImageWithSeries: typeof import('../src/server/services/seriesService.ts').enrichSingleImageWithSeries;
let parseChatSnapshot: typeof import('../src/server/services/seriesService.ts').parseChatSnapshot;
let describeInspectorParamChanges: typeof import('../src/server/services/seriesChatSnapshotUtils.ts').describeInspectorParamChanges;

let nextImgSeq = 1;

function insertImage(opts: {
  prompt: string;
  seed?: string;
  steps?: number;
  cfg?: number;
  sampler?: string;
  loras?: Array<{ name: string; modelStrength: number; clipStrength?: number }>;
}): number {
  const seq = nextImgSeq++;
  const hash = `hash_${String(seq).padStart(12, '0')}`;
  const imgId = Number(
    ctx.db
      .prepare(
        `INSERT INTO images (content_hash, relative_path, filename, file_size, width, height, format, file_mtime, is_missing)
         VALUES (?, ?, ?, 1024, 1024, 1536, 'PNG', '2026-11-29T00:00:00Z', 0)`
      )
      .run(hash, `img_${seq}.png`, `img_${seq}.png`).lastInsertRowid
  );
  ctx.db
    .prepare(
      `INSERT INTO image_metadata (image_id, positive_prompt, seed, steps, cfg, sampler, scheduler, denoise, batch_size, checkpoint_name)
       VALUES (?, ?, ?, ?, ?, ?, 'normal', 1, 1, 'base_v1.safetensors')`
    )
    .run(
      imgId,
      opts.prompt,
      opts.seed ?? '11111',
      opts.steps ?? 20,
      opts.cfg ?? 5.0,
      opts.sampler ?? 'euler'
    );

  for (const lora of opts.loras || []) {
    ctx.db
      .prepare(
        `INSERT INTO image_loras (image_id, lora_name, model_strength, clip_strength, provenance)
         VALUES (?, ?, ?, ?, 'embedded_api')`
      )
      .run(imgId, lora.name, lora.modelStrength, lora.clipStrength ?? lora.modelStrength);
  }
  return imgId;
}

before(async () => {
  ctx = await initTempDb('couchy-series-inspector-sync-test');
  ({
    attachGeneratedImageToSeries,
    attachUpscaledImageToSeries,
    attachGenerationItemOutputToSeries,
    enrichSingleImageWithSeries,
    parseChatSnapshot,
  } = await import('../src/server/services/seriesService.ts'));
  ({ describeInspectorParamChanges } = await import(
    '../src/server/services/seriesChatSnapshotUtils.ts'
  ));
});

after(() => {
  ctx.cleanup();
});

describe('Inspector & Quick Gen series conversation sync', () => {
  it('appends updated Inspector prompt and UI-only stats note onto an existing conversation stack', () => {
    const img1 = insertImage({ prompt: 'original sunset portrait', seed: '100', steps: 20 });
    const img2 = insertImage({ prompt: 'cinematic neon portrait', seed: '999', steps: 28 });

    const seriesId = attachGeneratedImageToSeries({
      imageId: img1,
      chatSnapshotJson: JSON.stringify([
        { id: 'u1', role: 'user', content: 'sunset portrait' },
        {
          id: 'a1',
          role: 'assistant',
          content: 'Here you go:',
          proposedPrompt: 'original sunset portrait',
          submitted: true,
        },
      ]),
    });
    assert.ok(seriesId);

    const changedStats = describeInspectorParamChanges(img1, {
      generationParams: {
        seed: '999',
        steps: 28,
        cfg: 5.0,
        sampler: 'euler',
        scheduler: 'normal',
        denoise: 1,
        batchSize: 1,
        checkpointName: 'base_v1.safetensors',
        vaeName: null,
      },
    });
    assert.deepEqual(changedStats, ['Seed', 'Steps (20 → 28)']);

    const resolvedSeriesId = attachUpscaledImageToSeries(img1, img2, {
      sourcePrompt: 'original sunset portrait',
      nextPrompt: 'cinematic neon portrait',
      changedStats,
    });
    assert.equal(resolvedSeriesId, seriesId);

    const row = ctx.db
      .prepare('SELECT chat_snapshot_json FROM image_series_items WHERE series_id = ? AND image_id = ?')
      .get(seriesId, img2) as { chat_snapshot_json: string };
    const msgs = parseChatSnapshot(row.chat_snapshot_json);
    assert.equal(msgs.length, 4);
    assert.equal(msgs[2].proposedPrompt, 'cinematic neon portrait');
    assert.equal(msgs[2].submitted, true);
    assert.equal(msgs[2].excludeFromAgent, undefined);
    assert.equal(msgs[3].excludeFromAgent, true);
    assert.match(msgs[3].content, /Stats changed in Inspector: Seed, Steps \(20 → 28\)/);
  });

  it('logs a stats-only note (excluded from Agent) without duplicating the prompt when only params changed', () => {
    const img1 = insertImage({
      prompt: 'studio fashion shot',
      seed: '555',
      loras: [{ name: 'style_a.safetensors', modelStrength: 0.8 }],
    });
    const img2 = insertImage({ prompt: 'studio fashion shot', seed: '777' });

    const seriesId = attachGeneratedImageToSeries({
      imageId: img1,
      chatSnapshotJson: JSON.stringify([
        {
          id: 'a-studio',
          role: 'assistant',
          content: 'Prompt:',
          proposedPrompt: 'studio fashion shot',
          submitted: true,
        },
      ]),
    });

    const changedStats = describeInspectorParamChanges(img1, {
      generationParams: { seed: '777' },
      loras: [{ loraName: 'style_a.safetensors', modelStrength: 1.0, clipStrength: 1.0 }],
    });
    assert.deepEqual(changedStats, ['Seed', 'LoRAs']);

    attachUpscaledImageToSeries(img1, img2, {
      sourcePrompt: 'studio fashion shot',
      nextPrompt: 'studio fashion shot',
      changedStats,
    });

    const row = ctx.db
      .prepare('SELECT chat_snapshot_json FROM image_series_items WHERE series_id = ? AND image_id = ?')
      .get(seriesId, img2) as { chat_snapshot_json: string };
    const msgs = parseChatSnapshot(row.chat_snapshot_json);
    assert.equal(msgs.length, 2);
    assert.equal(msgs[1].excludeFromAgent, true);
    assert.equal(msgs[1].proposedPrompt, null);
    assert.match(msgs[1].content, /Stats changed in Inspector: Seed, LoRAs/);
  });

  it('seeds standalone image step 0 with original prompt and step 1 with updated Inspector prompt', () => {
    const img1 = insertImage({ prompt: 'daylight cafe portrait' });
    const img2 = insertImage({ prompt: 'rainy night cafe portrait' });

    const newSeriesId = attachUpscaledImageToSeries(img1, img2, {
      sourcePrompt: 'daylight cafe portrait',
      nextPrompt: 'rainy night cafe portrait',
      changedStats: [],
    });
    assert.ok(newSeriesId);

    const enriched = enrichSingleImageWithSeries({ id: img2 } as any, newSeriesId);
    assert.equal(enriched.seriesItems?.length, 2);
    assert.equal(enriched.seriesItems?.[0].chatSnapshot[0].proposedPrompt, 'daylight cafe portrait');
    assert.equal(enriched.seriesItems?.[1].chatSnapshot.length, 2);
    assert.equal(
      enriched.seriesItems?.[1].chatSnapshot[1].proposedPrompt,
      'rainy night cafe portrait'
    );
  });

  it('continues the current stack from a middle step while preserving the stack latest chat history', () => {
    const img1 = insertImage({ prompt: 'prompt one' });
    const img2 = insertImage({ prompt: 'prompt two' });
    const img3 = insertImage({ prompt: 'prompt three' });
    const img4 = insertImage({ prompt: 'prompt four from step 1' });

    const seriesId = attachGeneratedImageToSeries({
      imageId: img1,
      chatSnapshotJson: JSON.stringify([
        { id: 'm1', role: 'assistant', content: 'Turn 1', proposedPrompt: 'prompt one', submitted: true },
      ]),
    });
    attachGeneratedImageToSeries({
      imageId: img2,
      seriesId,
      chatSnapshotJson: JSON.stringify([
        { id: 'm1', role: 'assistant', content: 'Turn 1', proposedPrompt: 'prompt one', submitted: true },
        { id: 'm2', role: 'assistant', content: 'Turn 2', proposedPrompt: 'prompt two', submitted: true },
      ]),
    });
    attachGeneratedImageToSeries({
      imageId: img3,
      seriesId,
      chatSnapshotJson: JSON.stringify([
        { id: 'm1', role: 'assistant', content: 'Turn 1', proposedPrompt: 'prompt one', submitted: true },
        { id: 'm2', role: 'assistant', content: 'Turn 2', proposedPrompt: 'prompt two', submitted: true },
        { id: 'm3', role: 'assistant', content: 'Turn 3', proposedPrompt: 'prompt three', submitted: true },
      ]),
    });

    // Run Workflow in Inspector from middle step img1 -> must continue same seriesId & keep m2/m3
    const resolvedSeriesId = attachUpscaledImageToSeries(img1, img4, {
      sourcePrompt: 'prompt one',
      nextPrompt: 'prompt four from step 1',
      changedStats: ['Seed'],
    });
    assert.equal(resolvedSeriesId, seriesId);

    const enriched = enrichSingleImageWithSeries({ id: img4 } as any, seriesId);
    assert.equal(enriched.seriesItems?.length, 4);
    assert.deepEqual(
      enriched.chatSnapshot?.map((m) => m.id),
      ['m1', 'm2', 'm3', `inspector-prompt-${img4}`, `inspector-stats-${img4}`]
    );
  });

  it('preserves conversation history and appends prompt for non-Agent Quick Gen Add-to-stack runs', () => {
    const img1 = insertImage({ prompt: 'beach golden hour' });
    const img2 = insertImage({ prompt: 'beach blue hour twilight' });

    const seriesId = attachGeneratedImageToSeries({
      imageId: img1,
      chatSnapshotJson: JSON.stringify([
        { id: 'c1', role: 'assistant', content: 'Initial:', proposedPrompt: 'beach golden hour', submitted: true },
      ]),
    });

    // Create a minimal workflow + non-Agent generation batch targeting the existing series
    const wfId = Number(
      ctx.db
        .prepare(
          `INSERT INTO workflows (workflow_hash, name, api_workflow_json) VALUES ('wf_sync_test', 'Test WF', '{}')`
        )
        .run().lastInsertRowid
    );
    const batchId = Number(
      ctx.db
        .prepare(
          `INSERT INTO generation_batches (workflow_id, mode, total_count, series_id, branch_from_image_id, chat_snapshot_json)
           VALUES (?, 'single', 1, ?, ?, NULL)`
        )
        .run(wfId, seriesId, img1).lastInsertRowid
    );
    const itemId = Number(
      ctx.db
        .prepare(
          `INSERT INTO generation_items (batch_id, item_index, prompt, seed, status)
           VALUES (?, 1, 'beach blue hour twilight', '12345', 'completed')`
        )
        .run(batchId).lastInsertRowid
    );

    const resolvedSeriesId = attachGenerationItemOutputToSeries(itemId, img2);
    assert.equal(resolvedSeriesId, seriesId);

    const enriched = enrichSingleImageWithSeries({ id: img2 } as any, seriesId);
    assert.equal(enriched.chatSnapshot?.length, 2);
    assert.equal(enriched.chatSnapshot?.[0].id, 'c1');
    assert.equal(enriched.chatSnapshot?.[1].proposedPrompt, 'beach blue hour twilight');
    assert.equal(enriched.chatSnapshot?.[1].excludeFromAgent, undefined);
  });
});
