import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';
import {
  normalizeBatchCharacterIds,
  normalizeLoraBasenameKey,
  parseBatchCharacterIds,
} from '../src/server/services/characterBatchUtils.ts';
import {
  buildReusedLoraSelections,
  mergePresetLoras,
  resolveActiveLoraStackData,
} from '../src/components/quickgen/quickGenStackHelpers.ts';
import {
  resolveImageReuseCharacters,
  resolvePrefillCharacters,
} from '../src/components/quickgen/quickGenUtils.ts';
import type { CharacterProfile, LoraPreset } from '../src/shared/types.ts';

let ctx: TempDbContext;
let runAssistedCharacterIdentificationForImage: typeof import('../src/server/services/characterService.ts').runAssistedCharacterIdentificationForImage;
let runAssistedCharacterIdentificationForAll: typeof import('../src/server/services/characterService.ts').runAssistedCharacterIdentificationForAll;
let listGenerationBatches: typeof import('../src/server/services/generationDispatchService.ts').listGenerationBatches;
let preserveFailedGenerationConversation: typeof import('../src/server/services/seriesService.ts').preserveFailedGenerationConversation;

before(async () => {
  ctx = await initTempDb('couchy-multi-char-phase1');
  ({
    runAssistedCharacterIdentificationForImage,
    runAssistedCharacterIdentificationForAll,
  } = await import('../src/server/services/characterService.ts'));
  ({ listGenerationBatches } = await import(
    '../src/server/services/generationDispatchService.ts'
  ));
  ({ preserveFailedGenerationConversation } = await import(
    '../src/server/services/seriesService.ts'
  ));
});

after(() => {
  ctx?.cleanup();
});

function makeCharProfile(id: number, name: string, loraName: string, triggerWord: string): CharacterProfile {
  return {
    id,
    name,
    description: '',
    physicalDescription: '',
    notes: '',
    portraitImageId: null,
    portraitContentHash: null,
    portraitThumbnailUrl: null,
    portraitCrop: null,
    allowCivitaiShare: false,
    isRetired: false,
    retiredAt: null,
    aliases: [],
    loras: [
      {
        id: id * 10,
        modelId: null,
        loraName,
        loraHash: null,
        loraCategory: 'character',
        appearanceLabel: 'Default',
        triggerWord,
        notes: '',
        isInstalled: true,
      },
    ],
    workflows: [],
    tags: [],
    collections: [],
    confirmedImageCount: 0,
    suggestedImageCount: 0,
    averageRating: 0,
    firstGenerationDate: null,
    latestGenerationDate: null,
    createdAt: '',
    updatedAt: '',
  };
}

describe('Phase 1 Multi-Character Support & LoRA Auto-Confirmation', () => {
  it('applies migration v34 with character_ids_json column on generation_batches', () => {
    const cols = (
      ctx.db.prepare('PRAGMA table_info(generation_batches)').all() as { name: string }[]
    ).map((c) => c.name);
    assert.ok(cols.includes('character_ids_json'));
  });

  it('normalizes batch character IDs (max 2 unique positive IDs) and LoRA basenames', () => {
    assert.deepEqual(normalizeBatchCharacterIds([5, 5, 8, 9], 2), [5, 8]);
    assert.deepEqual(normalizeBatchCharacterIds(undefined, 7), [7]);
    assert.deepEqual(parseBatchCharacterIds('[11, 22]', 11), [11, 22]);
    assert.deepEqual(parseBatchCharacterIds(null, 11), [11]);
    assert.equal(normalizeLoraBasenameKey('Characters\\Sub\\Alice_v2.safetensors'), 'alice_v2');
    assert.equal(normalizeLoraBasenameKey('chars/alice_v2.pt'), 'alice_v2');
  });

  it('auto-confirms 2 linked character LoRAs with path normalization, upgrades legacy suggestions, and preserves rejected rows', () => {
    const aliceId = Number(
      ctx.db.prepare(`INSERT INTO characters (name) VALUES ('Alice')`).run().lastInsertRowid
    );
    const bobId = Number(
      ctx.db.prepare(`INSERT INTO characters (name) VALUES ('Bob')`).run().lastInsertRowid
    );
    const caraId = Number(
      ctx.db.prepare(`INSERT INTO characters (name) VALUES ('Cara')`).run().lastInsertRowid
    );

    // Character LoRAs stored with Windows/Unix subfolder prefixes
    ctx.db
      .prepare(
        `INSERT INTO character_loras (character_id, lora_name, appearance_label) VALUES (?, ?, 'Default')`
      )
      .run(aliceId, 'Characters\\Alice_Krea_v2.safetensors');
    ctx.db
      .prepare(
        `INSERT INTO character_loras (character_id, lora_name, appearance_label) VALUES (?, ?, 'Casual')`
      )
      .run(bobId, 'people/bob_flux.safetensors');
    ctx.db
      .prepare(
        `INSERT INTO character_loras (character_id, lora_name, appearance_label) VALUES (?, ?, 'Default')`
      )
      .run(caraId, 'cara_v1.safetensors');

    // Image 1: uses Alice + Bob LoRAs (stored as basenames only) + mentions Cara in prompt only
    const img1Id = Number(
      ctx.db
        .prepare(
          `INSERT INTO images (content_hash, relative_path, filename, file_size, width, height, format, file_mtime)
           VALUES ('hash-img-1', 'img1.png', 'img1.png', 1000, 1024, 1536, 'png', '2026-12-01T00:00:00Z')`
        )
        .run().lastInsertRowid
    );
    ctx.db
      .prepare(`INSERT INTO image_metadata (image_id, positive_prompt) VALUES (?, ?)`)
      .run(img1Id, 'Two friends waving to Cara in the background');
    ctx.db
      .prepare(`INSERT INTO image_loras (image_id, lora_name) VALUES (?, ?)`)
      .run(img1Id, 'alice_krea_v2.safetensors');
    ctx.db
      .prepare(`INSERT INTO image_loras (image_id, lora_name) VALUES (?, ?)`)
      .run(img1Id, 'bob_flux.safetensors');

    // Seed a legacy 90% suggested row for Alice so we verify it gets upgraded to confirmed 1.0
    ctx.db
      .prepare(
        `INSERT INTO image_characters (image_id, image_content_hash, character_id, status, source, confidence)
         VALUES (?, 'hash-img-1', ?, 'suggested', 'lora_match', 0.9)`
      )
      .run(img1Id, aliceId);

    runAssistedCharacterIdentificationForImage(img1Id);

    const img1Links = ctx.db
      .prepare(
        `SELECT character_id, status, source, confidence, appearance_label
         FROM image_characters WHERE image_id = ? ORDER BY character_id ASC`
      )
      .all(img1Id) as Array<{
      character_id: number;
      status: string;
      source: string;
      confidence: number;
      appearance_label: string | null;
    }>;

    const aliceLink = img1Links.find((r) => r.character_id === aliceId);
    const bobLink = img1Links.find((r) => r.character_id === bobId);
    const caraLink = img1Links.find((r) => r.character_id === caraId);

    assert.equal(aliceLink?.status, 'confirmed');
    assert.equal(aliceLink?.confidence, 1);
    assert.equal(aliceLink?.source, 'lora_match');

    assert.equal(bobLink?.status, 'confirmed');
    assert.equal(bobLink?.confidence, 1);
    assert.equal(bobLink?.appearance_label, 'Casual');

    // Prompt-only match stays suggested at 0.75
    assert.equal(caraLink?.status, 'suggested');
    assert.equal(caraLink?.confidence, 0.75);

    // Unset portrait was auto-populated for Bob
    const bobRow = ctx.db
      .prepare('SELECT portrait_image_id FROM characters WHERE id = ?')
      .get(bobId) as { portrait_image_id: number | null };
    assert.equal(bobRow.portrait_image_id, img1Id);

    // Image 2: Cara LoRA is present, but user previously rejected Cara — bulk pass must NOT overwrite rejected
    const img2Id = Number(
      ctx.db
        .prepare(
          `INSERT INTO images (content_hash, relative_path, filename, file_size, width, height, format, file_mtime)
           VALUES ('hash-img-2', 'img2.png', 'img2.png', 1000, 1024, 1536, 'png', '2026-12-01T00:00:00Z')`
        )
        .run().lastInsertRowid
    );
    ctx.db
      .prepare(`INSERT INTO image_loras (image_id, lora_name) VALUES (?, ?)`)
      .run(img2Id, 'cara_v1.safetensors');
    ctx.db
      .prepare(
        `INSERT INTO image_characters (image_id, image_content_hash, character_id, status, source, confidence)
         VALUES (?, 'hash-img-2', ?, 'rejected', 'manual', 1.0)`
      )
      .run(img2Id, caraId);

    runAssistedCharacterIdentificationForAll();

    const img2Cara = ctx.db
      .prepare(
        `SELECT status FROM image_characters WHERE image_content_hash = 'hash-img-2' AND character_id = ?`
      )
      .get(caraId) as { status: string };
    assert.equal(img2Cara.status, 'rejected');
  });

  it('persists and resolves multi-character metadata on generation_batches and error recovery', () => {
    const c1 = Number(
      ctx.db.prepare(`INSERT INTO characters (name) VALUES ('Luna')`).run().lastInsertRowid
    );
    const c2 = Number(
      ctx.db.prepare(`INSERT INTO characters (name) VALUES ('Nova')`).run().lastInsertRowid
    );

    const batchId = Number(
      ctx.db
        .prepare(
          `INSERT INTO generation_batches
            (character_id, character_ids_json, mode, total_count, aspect_ratio, megapixels, width, height, chat_snapshot_json)
           VALUES (?, ?, 'single', 1, '2:3 (Portrait Photo)', 2.0, 1024, 1536, ?)`
        )
        .run(
          c1,
          JSON.stringify([c1, c2]),
          JSON.stringify([{ id: 'u1', role: 'user', content: 'Luna and Nova together' }])
        ).lastInsertRowid
    );
    const itemId = Number(
      ctx.db
        .prepare(
          `INSERT INTO generation_items (batch_id, item_index, prompt, seed, status)
           VALUES (?, 1, 'two friends walking', '12345', 'failed')`
        )
        .run(batchId).lastInsertRowid
    );

    const batches = listGenerationBatches(5);
    const found = batches.find((b) => b.id === batchId);
    assert.ok(found);
    assert.equal(found.characterId, c1);
    assert.deepEqual(found.characterIds, [c1, c2]);
    assert.equal(found.characterName, 'Luna · Nova');

    const recovery = preserveFailedGenerationConversation(itemId);
    assert.ok(recovery);
    assert.equal(recovery.characterId, c1);
    assert.deepEqual(recovery.characterIds, [c1, c2]);
  });

  it('stacks 2 attached characters with independent strengths and respects MAX_SYSTEM_LORAS cap', () => {
    const alice = makeCharProfile(1, 'Alice', 'chars/alice.safetensors', 'ohwx_alice');
    const bob = makeCharProfile(2, 'Bob', 'chars/bob.safetensors', 'ohwx_bob, studio');
    const cara = makeCharProfile(3, 'Cara', 'chars/cara.safetensors', 'ohwx_cara');

    // Prefill cap at 2 characters
    const resolvedPrefill = resolvePrefillCharacters({ characters: [alice, bob, cara] });
    assert.deepEqual(
      resolvedPrefill?.map((c) => c.id),
      [1, 2]
    );

    // Reuse from image with 2 confirmed characters
    const reusedChars = resolveImageReuseCharacters(
      {
        characters: [
          { id: 1, characterId: 1, characterName: 'Alice', status: 'confirmed', source: 'lora_match', confidence: 1, matchReason: null, appearanceLabel: null },
          { id: 2, characterId: 2, characterName: 'Bob', status: 'confirmed', source: 'lora_match', confidence: 1, matchReason: null, appearanceLabel: null },
          { id: 3, characterId: 3, characterName: 'Cara', status: 'suggested', source: 'prompt_alias', confidence: 0.75, matchReason: null, appearanceLabel: null },
        ],
      },
      [alice, bob, cara]
    );
    assert.deepEqual(
      reusedChars.map((c) => c.id),
      [1, 2]
    );

    // Reuse LoRA hydration preserves independent strengths per character
    const { reusedSelections, characterStrengths } = buildReusedLoraSelections({
      prefillLoras: [
        { loraName: 'alice.safetensors', modelStrength: 0.85, clipStrength: 0.85 },
        { loraName: 'bob.safetensors', modelStrength: 0.7, clipStrength: 0.7 },
        { loraName: 'film_grain.safetensors', modelStrength: 0.6, clipStrength: 0.6, showPill: true },
      ],
      prefillCharacters: [alice, bob],
      excludedKeySet: new Set(),
      loras: [],
    });
    assert.equal(characterStrengths[1], 0.85);
    assert.equal(characterStrengths[2], 0.7);
    assert.equal(reusedSelections.find((l) => l.loraName === 'alice.safetensors')?.showPill, false);
    assert.equal(reusedSelections.find((l) => l.loraName === 'bob.safetensors')?.showPill, false);
    assert.equal(reusedSelections.find((l) => l.loraName === 'film_grain.safetensors')?.showPill, true);

    // Stack resolution combines both characters' LoRAs, strengths, triggers, and caps at 5 LoRAs
    const stack = resolveActiveLoraStackData({
      attachedCharacters: [alice, bob],
      attachedLoras: [
        { loraName: 'style_1.safetensors', modelStrength: 0.5, clipStrength: 0.5, triggerWord: 'studio, neon' },
        { loraName: 'style_2.safetensors', modelStrength: 0.5, clipStrength: 0.5 },
        { loraName: 'style_3.safetensors', modelStrength: 0.5, clipStrength: 0.5 },
        { loraName: 'style_4_overflow.safetensors', modelStrength: 0.5, clipStrength: 0.5 },
      ],
      removedLoraKeys: new Set(),
      characterLoraStrengths: { 1: 0.85, 2: 0.7 },
      loras: [],
    });

    assert.equal(stack.selectedLoras.length, 5);
    assert.equal(stack.selectedLoras[0].loraName, 'chars/alice.safetensors');
    assert.equal(stack.selectedLoras[0].modelStrength, 0.85);
    assert.equal(stack.selectedLoras[1].loraName, 'chars/bob.safetensors');
    assert.equal(stack.selectedLoras[1].modelStrength, 0.7);
    assert.equal(stack.triggerWord, 'ohwx_alice, ohwx_bob, studio, neon');

    // Preset merge counts both character LoRAs toward the 5-LoRA cap
    const preset: LoraPreset = {
      id: 10,
      name: 'Quad Style',
      nickname: '',
      userDescription: '',
      agentDescription: '',
      pillColor: 'purple',
      checkpointName: null,
      checkpointDisplayName: null,
      items: [
        { id: 1, loraName: 'p1.safetensors', modelStrength: 0.8, clipStrength: 0.8, sortOrder: 0, displayName: 'p1', triggerWord: '' },
        { id: 2, loraName: 'p2.safetensors', modelStrength: 0.8, clipStrength: 0.8, sortOrder: 1, displayName: 'p2', triggerWord: '' },
        { id: 3, loraName: 'p3.safetensors', modelStrength: 0.8, clipStrength: 0.8, sortOrder: 2, displayName: 'p3', triggerWord: '' },
        { id: 4, loraName: 'p4.safetensors', modelStrength: 0.8, clipStrength: 0.8, sortOrder: 3, displayName: 'p4', triggerWord: '' },
      ],
      createdAt: '',
      updatedAt: '',
    };
    const merged = mergePresetLoras({
      prevLoras: [],
      preset,
      prevPreset: null,
      attachedCharacters: [alice, bob],
      removedLoraKeys: new Set(),
      respectRemovedKeys: false,
      loras: [],
    });
    assert.equal(merged.nextLoras.length, 3);
    assert.equal(merged.truncatedCount, 1);
  });
});
