import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';

let ctx: TempDbContext;
let compiler: typeof import('../src/server/services/workflowCompilerService.ts');
let registry: typeof import('../src/server/workflows/builtInWorkflowRegistry.ts');

before(async () => {
  ctx = await initTempDb('couchy-wf-test');
  compiler = await import('../src/server/services/workflowCompilerService.ts');
  registry = await import('../src/server/workflows/builtInWorkflowRegistry.ts');
});

after(() => {
  ctx?.cleanup();
});

describe('workflowCompilerService', () => {
  it('computes 64px-aligned dimensions from aspect ratio and megapixels', () => {
    const dims = compiler.computeDimensionsFromMegapixels('2:3 (Portrait Photo)', 2.0);
    assert.equal(dims.width % 64, 0);
    assert.equal(dims.height % 64, 0);
    assert.ok(dims.height > dims.width);
  });

  it('validates all built-in workflow JSON files on disk and flags missing tags', () => {
    const issues = registry.validateBuiltInWorkflows();
    assert.equal(issues.length, 0, 'all built-in workflows should pass COUCHY:* tag validation');

    const badIssues = registry.validateBuiltInWorkflows([
      {
        ...registry.BUILT_IN_WORKFLOWS[0],
        id: 'missing_tag_test',
        requiredTags: [registry.COUCHY_NODE_TAGS.NEGATIVE_PROMPT],
      },
    ]);
    assert.equal(badIssues.length, 1);
    assert.ok(badIssues[0].errors[0].includes('COUCHY:NEGATIVE_PROMPT'));
  });

  it('compiles default workflow with prompt, trigger, checkpoint path, deduped LoRAs, and upscale gating', () => {
    const wf = ctx.db
      .prepare('SELECT id FROM workflows ORDER BY is_default DESC, id ASC LIMIT 1')
      .get() as { id: number };
    assert.ok(wf?.id, 'default seeded workflow should exist');

    ctx.db
      .prepare(
        `INSERT INTO models (name, filename, model_type, comfyui_path, is_installed)
         VALUES (?, ?, ?, ?, 1)`
      )
      .run('Krea2 Custom', 'krea2_custom.safetensors', 'checkpoint', 'krea/krea2_custom.safetensors');
    ctx.db
      .prepare(
        `INSERT INTO models (name, filename, model_type, comfyui_path, is_installed)
         VALUES (?, ?, ?, ?, 1)`
      )
      .run('Heroine', 'heroine.safetensors', 'lora', 'chars/heroine.safetensors');

    const defaults = compiler.getWorkflowDefaults(wf.id);

    // Base generation <= 3.0 MP should keep inline upscale switch OFF and preserve default steps when omitted
    const baseGraph = compiler.compileWorkflowForGeneration({
      workflowId: wf.id,
      positivePrompt: 'warm sunset rooftop portrait',
      triggerWord: 'heroine_trigger, film_style',
      negativePrompt: '',
      seed: 123456,
      aspectRatio: '2:3 (Portrait Photo)',
      megapixels: 2.0,
      width: 1152,
      height: 1728,
      checkpointName: 'krea2_custom.safetensors',
      loras: [
        { loraName: 'heroine.safetensors', modelStrength: 0.9, clipStrength: 1.0 },
        { loraName: 'chars/heroine.safetensors', modelStrength: 0.5, clipStrength: 1.0 },
      ],
    });

    assert.equal(baseGraph['30_19'].inputs.value, 'warm sunset rooftop portrait');
    assert.equal(baseGraph['30_27'].inputs.string_b, 'heroine_trigger, film_style');
    assert.equal(baseGraph['30_10'].inputs.unet_name, 'krea/krea2_custom.safetensors');
    assert.equal(baseGraph['50'].inputs.lora_1.lora, 'chars/heroine.safetensors');
    assert.equal(baseGraph['50'].inputs.lora_1.strength, 0.9);
    assert.equal(baseGraph['50'].inputs.lora_2, undefined);
    assert.equal(baseGraph['30_23'].inputs.value, true);
    assert.equal(baseGraph['49'].inputs.megapixels, 2);
    assert.equal(baseGraph['51'].inputs.switch, false);
    if (defaults.defaultSteps) {
      assert.equal(baseGraph['30_3'].inputs.steps, defaults.defaultSteps);
    }

    // High-MP request (> 3.0 MP) should clamp ResolutionSelector <= 3.0 and flip inline upscale switch ON
    const upscaledGraph = compiler.compileWorkflowForGeneration({
      workflowId: wf.id,
      positivePrompt: 'night neon alley',
      negativePrompt: '',
      seed: 777,
      aspectRatio: '16:9 (Landscape Wide)',
      megapixels: 5.5,
      steps: 14,
      width: 1920,
      height: 1088,
      loras: [],
    });

    assert.equal(upscaledGraph['49'].inputs.megapixels, 3);
    assert.equal(upscaledGraph['51'].inputs.switch, true);
    assert.equal(upscaledGraph['52'].inputs.megapixels, 5.5);
    assert.equal(upscaledGraph['30_3'].inputs.steps, 14);
    assert.equal(upscaledGraph['30_23'].inputs.value, false);
  });

  it('compiles accurately via COUCHY:* tags even when all node IDs are completely renumbered', () => {
    const original = registry.loadBuiltInWorkflowDiskGraph(registry.BUILT_IN_WORKFLOWS[0])!;
    const renumbered: Record<string, any> = {};
    const idMap = new Map<string, string>();
    Object.keys(original).forEach((oldId, idx) => {
      idMap.set(oldId, String(900 + idx));
    });

    for (const [oldId, node] of Object.entries(original)) {
      const cloned = JSON.parse(JSON.stringify(node));
      if (cloned.inputs) {
        for (const [k, v] of Object.entries(cloned.inputs)) {
          if (Array.isArray(v) && v.length >= 2 && idMap.has(String(v[0]))) {
            cloned.inputs[k] = [idMap.get(String(v[0])), v[1]];
          }
        }
      }
      renumbered[idMap.get(oldId)!] = cloned;
    }

    const info = ctx.db
      .prepare(
        `INSERT INTO workflows (name, description, is_saved_library, api_workflow_json, workflow_hash)
         VALUES (?, ?, 1, ?, ?)`
      )
      .run('Renumbered Krea2 Test', 'Renumbered IDs test', JSON.stringify(renumbered), 'renumbered-test-hash');
    const wfId = Number(info.lastInsertRowid);

    const compiled = compiler.compileWorkflowForGeneration({
      workflowId: wfId,
      positivePrompt: 'renumbered prompt test',
      triggerWord: 'renum_trig',
      negativePrompt: '',
      seed: 424242,
      aspectRatio: '1:1 (Square)',
      megapixels: 4.5,
      steps: 12,
      width: 1536,
      height: 1536,
      checkpointName: 'krea2_custom.safetensors',
      loras: [{ loraName: 'heroine.safetensors', modelStrength: 0.85, clipStrength: 0.85 }],
    });

    assert.equal(
      registry.findNodeEntryByTag(compiled, registry.COUCHY_NODE_TAGS.PROMPT)?.[1].inputs.value,
      'renumbered prompt test'
    );
    assert.equal(
      registry.findNodeEntryByTag(compiled, registry.COUCHY_NODE_TAGS.TRIGGER)?.[1].inputs.string_b,
      'renum_trig'
    );
    assert.equal(
      registry.findNodeEntryByTag(compiled, registry.COUCHY_NODE_TAGS.MODEL)?.[1].inputs.unet_name,
      'krea/krea2_custom.safetensors'
    );
    assert.equal(
      registry.findNodeEntryByTag(compiled, registry.COUCHY_NODE_TAGS.SAMPLER)?.[1].inputs.seed,
      424242
    );
    assert.equal(
      registry.findNodeEntryByTag(compiled, registry.COUCHY_NODE_TAGS.SAMPLER)?.[1].inputs.steps,
      12
    );
    assert.equal(
      registry.findNodeEntryByTag(compiled, registry.COUCHY_NODE_TAGS.UPSCALE_SWITCH)?.[1].inputs.switch,
      true
    );
    assert.equal(
      registry.findNodeEntryByTag(compiled, registry.COUCHY_NODE_TAGS.UPSCALE_SCALE)?.[1].inputs.megapixels,
      4.5
    );
    assert.equal(
      registry.findNodeEntryByTag(compiled, registry.COUCHY_NODE_TAGS.ENABLE_LORA)?.[1].inputs.value,
      true
    );
  });

  it('supports future model families (CheckpointLoaderSimple, COUCHY:NEGATIVE_PROMPT, split SEED/STEPS) without ID collisions', () => {
    const syntheticModelGraph = {
      '50': {
        class_type: 'PreviewImage',
        inputs: { images: ['6', 0] },
        _meta: { title: 'Unrelated Node At ID 50' },
      },
      '1': {
        class_type: 'CheckpointLoaderSimple',
        inputs: { ckpt_name: 'sdxl_base.safetensors' },
        _meta: { title: 'COUCHY:MODEL' },
      },
      '2': {
        class_type: 'CLIPTextEncode',
        inputs: { text: '', clip: ['1', 1] },
        _meta: { title: 'COUCHY:PROMPT' },
      },
      '3': {
        class_type: 'CLIPTextEncode',
        inputs: { text: '', clip: ['1', 1] },
        _meta: { title: 'COUCHY:NEGATIVE_PROMPT' },
      },
      '4': {
        class_type: 'RandomNoise',
        inputs: { noise_seed: 1 },
        _meta: { title: 'COUCHY:SEED' },
      },
      '5': {
        class_type: 'BasicScheduler',
        inputs: { steps: 20, scheduler: 'normal' },
        _meta: { title: 'COUCHY:STEPS' },
      },
      '6': {
        class_type: 'EmptyLatentImage',
        inputs: { width: 1024, height: 1024, batch_size: 1 },
        _meta: { title: 'COUCHY:RESOLUTION' },
      },
      '7': {
        class_type: 'LoraLoader',
        inputs: { lora_name: '', strength_model: 1.0, strength_clip: 1.0 },
        _meta: { title: 'COUCHY:LORAS' },
      },
    };

    const info = ctx.db
      .prepare(
        `INSERT INTO workflows (name, description, is_saved_library, api_workflow_json, workflow_hash)
         VALUES (?, ?, 1, ?, ?)`
      )
      .run('Synthetic SDXL/Flux', 'Future model test', JSON.stringify(syntheticModelGraph), 'synthetic-sdxl-hash');
    const wfId = Number(info.lastInsertRowid);

    const compiled = compiler.compileWorkflowForGeneration({
      workflowId: wfId,
      positivePrompt: 'cinematic foggy harbor',
      negativePrompt: 'blurry, lowres',
      seed: 987654321,
      aspectRatio: '16:9',
      megapixels: 2.0,
      steps: 28,
      width: 1856,
      height: 1024,
      checkpointName: 'sdxl_custom.safetensors',
      loras: [{ loraName: 'heroine.safetensors', modelStrength: 0.75, clipStrength: 0.6 }],
    });

    assert.equal(compiled['1'].inputs.ckpt_name, 'sdxl_custom.safetensors');
    assert.equal(compiled['2'].inputs.text, 'cinematic foggy harbor');
    assert.equal(compiled['3'].inputs.text, 'blurry, lowres');
    assert.equal(compiled['4'].inputs.noise_seed, 987654321);
    assert.equal(compiled['5'].inputs.steps, 28);
    assert.equal(compiled['6'].inputs.width, 1856);
    assert.equal(compiled['6'].inputs.height, 1024);
    assert.equal(compiled['7'].inputs.lora_name, 'chars/heroine.safetensors');
    assert.equal(compiled['7'].inputs.strength_model, 0.75);
    assert.equal(compiled['7'].inputs.strength_clip, 0.6);
    // Unrelated node at ID '50' must never be polluted with lora_1
    assert.equal(compiled['50'].inputs.lora_1, undefined);
  });

  it('uses disk JSON as source of truth for built-in workflows while overlaying app_settings preferences', () => {
    const wf = ctx.db
      .prepare("SELECT id, workflow_hash FROM workflows WHERE workflow_hash = 'default-krea2-turbo-workflow'")
      .get() as { id: number; workflow_hash: string };

    // Corrupt SQLite api_workflow_json with stale dummy JSON — disk JSON must still win
    ctx.db
      .prepare('UPDATE workflows SET api_workflow_json = ? WHERE id = ?')
      .run(JSON.stringify({ stale: { class_type: 'StaleNode', inputs: {} } }), wf.id);

    registry.saveBuiltInWorkflowPreferences(wf.workflow_hash, {
      modelName: 'persisted_disk_truth.safetensors',
    });

    const loaded = compiler.getExecutableApiGraph({ id: wf.id, workflow_hash: wf.workflow_hash })!;
    assert.equal(loaded.stale, undefined);
    assert.equal(
      registry.findNodeEntryByTag(loaded, registry.COUCHY_NODE_TAGS.MODEL)?.[1].inputs.unet_name,
      'persisted_disk_truth.safetensors'
    );
  });
});
