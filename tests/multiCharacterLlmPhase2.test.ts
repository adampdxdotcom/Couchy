import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';

let ctx: TempDbContext;
let promptUtils: typeof import('../src/server/services/llm/llmPromptUtils.ts');
let verification: typeof import('../src/server/services/llm/batchPromptVerification.ts');
let batchExpansion: typeof import('../src/server/services/llm/batchExpansionService.ts');
let compiler: typeof import('../src/server/services/workflowCompilerService.ts');

before(async () => {
  ctx = await initTempDb('couchy-duo-llm-p2');
  promptUtils = await import('../src/server/services/llm/llmPromptUtils.ts');
  verification = await import('../src/server/services/llm/batchPromptVerification.ts');
  batchExpansion = await import('../src/server/services/llm/batchExpansionService.ts');
  compiler = await import('../src/server/services/workflowCompilerService.ts');
});

after(() => {
  ctx?.cleanup();
});

describe('Phase 2: Automatic 2-Character Local LLM Prompting & Trigger Binding', () => {
  it('automatically switches between single-character and dual-character context blocks', () => {
    const aliceId = Number(
      ctx.db
        .prepare(
          `INSERT INTO characters (name, description, physical_description)
           VALUES (?, ?, ?)`
        )
        .run('Alice Vance', 'Confident editorial model', 'Tall slender woman with long blonde hair')
        .lastInsertRowid
    );
    const mayaId = Number(
      ctx.db
        .prepare(
          `INSERT INTO characters (name, description, physical_description)
           VALUES (?, ?, ?)`
        )
        .run('Maya Lin', 'Playful indie musician', 'Petite woman with short jet-black bob hair')
        .lastInsertRowid
    );

    ctx.db
      .prepare(
        `INSERT INTO character_loras (character_id, lora_name, appearance_label, lora_category, trigger_word)
         VALUES (?, ?, ?, 'character', ?)`
      )
      .run(aliceId, 'chars/alice_v1.safetensors', 'Blonde', 'sks_alice');
    ctx.db
      .prepare(
        `INSERT INTO character_loras (character_id, lora_name, appearance_label, lora_category, trigger_word)
         VALUES (?, ?, ?, 'character', ?)`
      )
      .run(mayaId, 'chars/maya_v2.safetensors', 'Short Bob', 'ohwx_maya');

    // 1) Single character stays in standard single-character mode
    const singleCtx = promptUtils.buildLlmCharacterAndLoraContext({
      characters: [{ name: 'Alice Vance' }],
      loraNames: ['chars/alice_v1.safetensors'],
    });
    assert.equal(singleCtx.isDualCharacter, false);
    assert.deepEqual(singleCtx.resolvedCharacterNames, ['Alice Vance']);
    assert.deepEqual(singleCtx.preserveTriggerTokens, []);
    assert.ok(singleCtx.characterBlock?.includes('Active Character Variant: Blonde'));
    assert.equal(singleCtx.characterBlock?.includes('DUAL-CHARACTER MODE'), false);

    // 2) Two explicit characters automatically trigger Dual-Character Mode with distinct Subject 1 / Subject 2 blocks
    const duoExplicit = promptUtils.buildLlmCharacterAndLoraContext({
      characters: [{ name: 'Alice Vance' }, { name: 'Maya Lin' }],
      loraNames: ['chars/alice_v1.safetensors', 'chars/maya_v2.safetensors'],
    });
    assert.equal(duoExplicit.isDualCharacter, true);
    assert.deepEqual(duoExplicit.resolvedCharacterNames, ['Alice Vance', 'Maya Lin']);
    assert.deepEqual(duoExplicit.preserveTriggerTokens, ['sks_alice', 'ohwx_maya']);
    assert.ok(duoExplicit.characterBlock?.includes('DUAL-CHARACTER MODE (2 SUBJECTS IN FRAME)'));
    assert.ok(duoExplicit.characterBlock?.includes('Subject 1:'));
    assert.ok(duoExplicit.characterBlock?.includes('Trigger Token: sks_alice'));
    assert.ok(duoExplicit.characterBlock?.includes('Subject 2:'));
    assert.ok(duoExplicit.characterBlock?.includes('Trigger Token: ohwx_maya'));
    assert.ok(duoExplicit.characterBlock?.includes('short jet-black bob hair'));

    // 3) Auto-detects 2nd character when only Character 1 is explicit and Character 2's LoRA is attached directly
    const duoAutoFromLora = promptUtils.buildLlmCharacterAndLoraContext({
      characterName: 'Alice Vance',
      loraNames: ['chars/alice_v1.safetensors', 'chars/maya_v2.safetensors'],
    });
    assert.equal(duoAutoFromLora.isDualCharacter, true);
    assert.deepEqual(duoAutoFromLora.resolvedCharacterNames, ['Alice Vance', 'Maya Lin']);
    assert.deepEqual(duoAutoFromLora.preserveTriggerTokens, ['sks_alice', 'ohwx_maya']);
  });

  it('sanitizes 2-character prompts without conflating subjects while preserving active trigger tokens', () => {
    // Legacy single-character behavior unchanged
    assert.equal(
      promptUtils.sanitizeAgentPrompt('Cinematic shot of Alice wearing alice_v1.safetensors.', 'Alice'),
      'Cinematic shot of the subject wearing.'
    );

    // Dual-character mode maps leaked personal names to distinct slots & preserves trigger words
    const duoCleaned = promptUtils.sanitizeAgentPrompt(
      'On the left, sks_alice (Alice Vance) leans on the rail while on the right ohwx_maya (Maya Lin) laughs, using maya_v2.safetensors.',
      ['Alice Vance', 'Maya Lin'],
      ['sks_alice', 'ohwx_maya']
    );
    assert.ok(duoCleaned.includes('sks_alice'));
    assert.ok(duoCleaned.includes('ohwx_maya'));
    assert.ok(duoCleaned.includes('the first subject'));
    assert.ok(duoCleaned.includes('the second subject'));
    assert.equal(duoCleaned.includes('Alice Vance'), false);
    assert.equal(duoCleaned.includes('Maya Lin'), false);
    assert.equal(duoCleaned.includes('.safetensors'), false);

    // When a character's name IS their trigger token in duo mode, preserve it instead of stripping
    const sameNameTrigger = promptUtils.sanitizeAgentPrompt(
      'On the left Elena smiles while Maya pours coffee on the right.',
      ['Elena', 'Maya'],
      ['elena', 'maya']
    );
    assert.equal(sameNameTrigger, 'On the left Elena smiles while Maya pours coffee on the right.');
  });

  it('extracts dual-character batch shots cleanly and formats dual-subject offline fallback shots', () => {
    const extracted = verification.extractPromptFromBatchShotResponse(
      '<proposed_prompt>35mm candid duo shot: on the left sks_alice (Alice Vance) adjusts her coat while on the right ohwx_maya (Maya Lin) holds a camera.</proposed_prompt>',
      ['Alice Vance', 'Maya Lin'],
      ['sks_alice', 'ohwx_maya']
    );
    assert.ok(extracted.includes('sks_alice'));
    assert.ok(extracted.includes('ohwx_maya'));
    assert.ok(extracted.includes('the first subject'));
    assert.ok(extracted.includes('the second subject'));

    const fallbackShots = batchExpansion.buildOfflineFallbackShots({
      theme: 'rooftop sunset conversation',
      basePromptTemplate: 'editorial photo of {character}, {theme}',
      characterName: 'Alice Vance',
      characterNames: ['Alice Vance', 'Maya Lin'],
      isDualCharacter: true,
      count: 2,
    });
    assert.equal(fallbackShots.length, 2);
    assert.ok(fallbackShots[0].toLowerCase().includes('the two subjects'));
  });

  it('deduplicates inline dual-character trigger tokens from ComfyUI node #30_27 string_b', () => {
    const wf = ctx.db.prepare(`SELECT id FROM workflows LIMIT 1`).get() as { id: number };
    assert.ok(wf?.id);

    const compiled = compiler.compileWorkflowForGeneration({
      workflowId: wf.id,
      positivePrompt:
        '35mm candid shot: on the left sks_alice laughs warmly while on the right ohwx_maya holds an espresso cup.',
      triggerWord: 'sks_alice, ohwx_maya, analog_film',
      negativePrompt: '',
      seed: 987654,
      aspectRatio: '3:2 (Landscape Photo)',
      megapixels: 2.0,
      width: 1728,
      height: 1152,
      loras: [],
    });

    // sks_alice and ohwx_maya are already bound inline, so only unembedded analog_film stays in string_b
    assert.equal(compiled['30_27'].inputs.string_b, 'analog_film');
  });
});
