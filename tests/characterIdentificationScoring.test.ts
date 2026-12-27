import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildCharacterPromptTerms,
  buildCharacterTriggerTerms,
  evaluatePromptSuggestion,
  hasMultiSubjectPromptCues,
  matchUnlinkedCharacterLora,
} from '../src/server/services/characters/characterIdentificationScoring.ts';
import { db, runMigrations } from '../src/server/db.ts';
import { runAssistedCharacterIdentificationForImage } from '../src/server/services/characters/characterIdentificationService.ts';

test('suppresses common-word color references like "violet dress" and "deep violet lighting"', () => {
  const violetTerms = buildCharacterPromptTerms('Violet', []);

  const dressHit = evaluatePromptSuggestion({
    prompt: 'portrait of a woman wearing a violet dress under deep violet lighting',
    promptTerms: violetTerms,
    triggerTerms: [],
    characterHasLinkedLoras: false,
    otherCharacterConfirmed: false,
    hasMultiSubjectCues: false,
  });
  assert.equal(dressHit, null);

  const eyesHit = evaluatePromptSuggestion({
    prompt: 'close up photo, soft violet eyes and neon violet glow',
    promptTerms: violetTerms,
    triggerTerms: [],
    characterHasLinkedLoras: false,
    otherCharacterConfirmed: false,
    hasMultiSubjectCues: false,
  });
  assert.equal(eyesHit, null);
});

test('tiers confidence across unlinked LoRAs (90%), trigger words (85%), distinctive names (75%), and common names (70%/45%)', () => {
  const violetTerms = buildCharacterPromptTerms('Violet', []);
  const violetTriggerTerms = buildCharacterTriggerTerms([
    {
      lname: 'violet_v1.safetensors',
      baseName: 'violet_v1',
      hashLower: null,
      triggerWord: 'vlt_char',
      appearanceLabel: 'Default',
    },
  ]);

  // 1. Unlinked character LoRA filename -> 90%, while style/lighting LoRA is ignored
  const unlinkedHit = matchUnlinkedCharacterLora({
    imageLoras: [
      { lname: 'violet_lighting_v1.safetensors', baseName: 'violet_lighting_v1', hashLower: null },
      { lname: 'violet_krea_v2.safetensors', baseName: 'violet_krea_v2', hashLower: null },
    ],
    claimedLoraBasenames: new Set(),
    promptTerms: violetTerms,
    triggerTerms: violetTriggerTerms,
  });
  assert.ok(unlinkedHit);
  assert.equal(unlinkedHit.confidence, 0.9);
  assert.equal(unlinkedHit.source, 'lora_match');
  assert.match(unlinkedHit.reason, /violet_krea_v2/i);

  const styleOnly = matchUnlinkedCharacterLora({
    imageLoras: [
      { lname: 'violet_lighting_v1.safetensors', baseName: 'violet_lighting_v1', hashLower: null },
    ],
    claimedLoraBasenames: new Set(),
    promptTerms: violetTerms,
    triggerTerms: violetTriggerTerms,
  });
  assert.equal(styleOnly, null);

  // 2. Distinctive trigger word in prompt -> 85%
  const triggerHit = evaluatePromptSuggestion({
    prompt: 'vlt_char smiling in a sunlit cafe',
    promptTerms: violetTerms,
    triggerTerms: violetTriggerTerms,
    characterHasLinkedLoras: true,
    otherCharacterConfirmed: false,
    hasMultiSubjectCues: false,
  });
  assert.ok(triggerHit);
  assert.equal(triggerHit.confidence, 0.85);

  // 3. Distinctive character name -> 75%
  const malloryHit = evaluatePromptSuggestion({
    prompt: 'candid portrait of mallory laughing outdoors',
    promptTerms: buildCharacterPromptTerms('Mallory', []),
    triggerTerms: [],
    characterHasLinkedLoras: false,
    otherCharacterConfirmed: false,
    hasMultiSubjectCues: false,
  });
  assert.ok(malloryHit);
  assert.equal(malloryHit.confidence, 0.75);

  // 4. Capitalized common-word name in non-descriptive usage -> 70%
  const capCommonHit = evaluatePromptSuggestion({
    prompt: 'Violet laughing at a cafe table',
    promptTerms: violetTerms,
    triggerTerms: [],
    characterHasLinkedLoras: false,
    otherCharacterConfirmed: false,
    hasMultiSubjectCues: false,
  });
  assert.ok(capCommonHit);
  assert.equal(capCommonHit.confidence, 0.7);

  // 5. Bare lowercase common-word name (no LoRAs, no other confirmed char) -> 45%
  const weakCommonHit = evaluatePromptSuggestion({
    prompt: 'candid snapshot, violet laughing at a cafe table',
    promptTerms: violetTerms,
    triggerTerms: [],
    characterHasLinkedLoras: false,
    otherCharacterConfirmed: false,
    hasMultiSubjectCues: false,
  });
  assert.ok(weakCommonHit);
  assert.equal(weakCommonHit.confidence, 0.45);
});

test('two-pass identification confirms Mallory LoRA, suppresses & prunes stale Violet color suggestion, and allows multi-subject scenes', () => {
  runMigrations();
  const suffix = `idtest_${Date.now()}`;
  const hashSolo = `${suffix}_solo`;
  const hashDuo = `${suffix}_duo`;
  const loraMallory = `${suffix}_xmelx.safetensors`;
  const loraViolet = `${suffix}_violet_v1.safetensors`;

  let charMalloryId = 0;
  let charVioletId = 0;
  let imgSoloId = 0;
  let imgDuoId = 0;

  try {
    charMalloryId = Number(
      db.prepare('INSERT INTO characters (name) VALUES (?)').run(`Mallory_${suffix}`).lastInsertRowid
    );
    charVioletId = Number(
      db.prepare('INSERT INTO characters (name) VALUES (?)').run('Violet').lastInsertRowid
    );
    db.prepare(
      'INSERT INTO character_loras (character_id, lora_name, trigger_word, appearance_label) VALUES (?, ?, ?, ?)'
    ).run(charMalloryId, loraMallory, `xmelx_${suffix}`, 'Default');
    db.prepare(
      'INSERT INTO character_loras (character_id, lora_name, trigger_word, appearance_label) VALUES (?, ?, ?, ?)'
    ).run(charVioletId, loraViolet, `vlt_${suffix}`, 'Default');

    // Solo image: Mallory's LoRA is active, prompt mentions "violet" as color, AND a stale 75% Violet suggestion exists
    imgSoloId = Number(
      db
        .prepare(
          `INSERT INTO images (content_hash, relative_path, filename, file_size, width, height, format, file_mtime, is_missing)
           VALUES (?, ?, ?, 1024, 1024, 1536, 'png', '2026-12-26T00:00:00Z', 0)`
        )
        .run(hashSolo, `test/${hashSolo}.png`, `${hashSolo}.png`).lastInsertRowid
    );
    db.prepare('INSERT INTO image_metadata (image_id, positive_prompt) VALUES (?, ?)').run(
      imgSoloId,
      `xmelx_${suffix} woman wearing a violet sweater with subtle violet lighting`
    );
    db.prepare('INSERT INTO image_loras (image_id, lora_name) VALUES (?, ?)').run(
      imgSoloId,
      loraMallory
    );
    db.prepare(
      `INSERT INTO image_characters
        (image_id, image_content_hash, character_id, status, source, confidence, match_reason)
       VALUES (?, ?, ?, 'suggested', 'prompt_alias', 0.75, 'Prompt text matched character name/alias: "Violet"')`
    ).run(imgSoloId, hashSolo, charVioletId);

    runAssistedCharacterIdentificationForImage(imgSoloId);

    const soloRows = db
      .prepare('SELECT character_id, status, confidence FROM image_characters WHERE image_content_hash = ?')
      .all(hashSolo) as Array<{ character_id: number; status: string; confidence: number }>;

    assert.equal(soloRows.length, 1);
    assert.equal(soloRows[0].character_id, charMalloryId);
    assert.equal(soloRows[0].status, 'confirmed');
    assert.equal(soloRows[0].confidence, 1.0);

    // Multi-subject image: Mallory's LoRA + "two women, Violet smiling together" -> Violet IS suggested
    assert.equal(hasMultiSubjectPromptCues('two women smiling together, Violet and Mallory'), true);
    imgDuoId = Number(
      db
        .prepare(
          `INSERT INTO images (content_hash, relative_path, filename, file_size, width, height, format, file_mtime, is_missing)
           VALUES (?, ?, ?, 1024, 1024, 1536, 'png', '2026-12-26T00:00:00Z', 0)`
        )
        .run(hashDuo, `test/${hashDuo}.png`, `${hashDuo}.png`).lastInsertRowid
    );
    db.prepare('INSERT INTO image_metadata (image_id, positive_prompt) VALUES (?, ?)').run(
      imgDuoId,
      `two women smiling together, xmelx_${suffix} and Violet at a cafe`
    );
    db.prepare('INSERT INTO image_loras (image_id, lora_name) VALUES (?, ?)').run(
      imgDuoId,
      loraMallory
    );

    runAssistedCharacterIdentificationForImage(imgDuoId);

    const duoRows = db
      .prepare('SELECT character_id, status, confidence FROM image_characters WHERE image_content_hash = ?')
      .all(hashDuo) as Array<{ character_id: number; status: string; confidence: number }>;

    const malloryDuo = duoRows.find((r) => r.character_id === charMalloryId);
    const violetDuo = duoRows.find((r) => r.character_id === charVioletId);
    assert.equal(malloryDuo?.status, 'confirmed');
    assert.equal(violetDuo?.status, 'suggested');
    assert.equal(violetDuo?.confidence, 0.7);
  } finally {
    db.prepare('DELETE FROM image_characters WHERE image_content_hash IN (?, ?)').run(
      hashSolo,
      hashDuo
    );
    if (imgSoloId) {
      db.prepare('DELETE FROM image_loras WHERE image_id = ?').run(imgSoloId);
      db.prepare('DELETE FROM image_metadata WHERE image_id = ?').run(imgSoloId);
      db.prepare('DELETE FROM images WHERE id = ?').run(imgSoloId);
    }
    if (imgDuoId) {
      db.prepare('DELETE FROM image_loras WHERE image_id = ?').run(imgDuoId);
      db.prepare('DELETE FROM image_metadata WHERE image_id = ?').run(imgDuoId);
      db.prepare('DELETE FROM images WHERE id = ?').run(imgDuoId);
    }
    if (charMalloryId) {
      db.prepare('DELETE FROM character_loras WHERE character_id = ?').run(charMalloryId);
      db.prepare('DELETE FROM characters WHERE id = ?').run(charMalloryId);
    }
    if (charVioletId) {
      db.prepare('DELETE FROM character_loras WHERE character_id = ?').run(charVioletId);
      db.prepare('DELETE FROM characters WHERE id = ?').run(charVioletId);
    }
  }
});
