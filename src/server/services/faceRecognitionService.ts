import fs from 'fs';
import { db } from '../db.ts';
import { resolveCharacterPortraitId } from './characterService.ts';
import { resolveImageDiskPath } from './scannerService.ts';
import {
  cosineSimilarity,
  decodeEmbeddingBase64,
  encodeEmbeddingBase64,
} from './faceAlignmentUtils.ts';
import {
  areFaceModelsDownloaded,
  ensureFaceModelsReady,
  extractFaceEmbeddings,
} from './faceInferenceRuntime.ts';

export {
  areFaceModelsDownloaded,
  ensureFaceModelsReady,
  extractFaceEmbeddings,
};

const DEFAULT_MIN_SIMILARITY = 0.38;

/**
 * Synchronizes SQLite face embeddings for all characters using their portrait image
 * plus up to 2 highest-rated confirmed single-face gallery images for angle robustness.
 */
export async function syncCharacterFaceEmbeddings(): Promise<number> {
  const charRows = db
    .prepare('SELECT id, name, portrait_image_id, portrait_content_hash FROM characters')
    .all() as Array<{
    id: number;
    name: string;
    portrait_image_id: number | null;
    portrait_content_hash: string | null;
  }>;

  if (charRows.length === 0) return 0;

  const upsertStmt = db.prepare(`
    INSERT INTO character_face_embeddings
      (character_id, image_id, image_content_hash, source_kind, face_index, embedding_b64, det_score)
    VALUES (?, ?, ?, ?, 0, ?, ?)
    ON CONFLICT(character_id, image_content_hash, face_index) DO UPDATE SET
      image_id = excluded.image_id,
      source_kind = excluded.source_kind,
      embedding_b64 = excluded.embedding_b64,
      det_score = excluded.det_score
  `);

  const hasExistingHashStmt = db.prepare(
    'SELECT 1 FROM character_face_embeddings WHERE character_id = ? AND image_content_hash = ? LIMIT 1'
  );

  for (const charRow of charRows) {
    const candidateSources: Array<{
      imageId: number;
      contentHash: string;
      relativePath: string;
      isUploadedRef: number;
      sourceKind: 'portrait' | 'confirmed';
    }> = [];

    const portraitId = resolveCharacterPortraitId(charRow);
    if (portraitId) {
      const pImg = db
        .prepare(
          'SELECT id, content_hash, relative_path, COALESCE(is_uploaded_reference, 0) AS is_uploaded_reference FROM images WHERE id = ? AND is_missing = 0'
        )
        .get(portraitId) as
        | {
            id: number;
            content_hash: string;
            relative_path: string;
            is_uploaded_reference: number;
          }
        | undefined;

      if (pImg) {
        // Purge stale 'portrait' embeddings if this character switched to a different portrait
        db.prepare(
          `DELETE FROM character_face_embeddings
           WHERE character_id = ? AND source_kind = 'portrait' AND image_content_hash != ?`
        ).run(charRow.id, pImg.content_hash);

        candidateSources.push({
          imageId: pImg.id,
          contentHash: pImg.content_hash,
          relativePath: pImg.relative_path,
          isUploadedRef: pImg.is_uploaded_reference,
          sourceKind: 'portrait',
        });
      }
    }

    // Add up to 2 top-rated confirmed gallery images as extra angle/lighting references
    const confirmedRows = db
      .prepare(
        `SELECT i.id, i.content_hash, i.relative_path, COALESCE(i.is_uploaded_reference, 0) AS is_uploaded_reference
         FROM image_characters ic
         JOIN images i ON i.content_hash = ic.image_content_hash AND i.is_missing = 0
         LEFT JOIN ratings r ON r.content_hash = i.content_hash
         WHERE ic.character_id = ? AND ic.status = 'confirmed'
         ORDER BY i.id = ? DESC, COALESCE(r.rating, 0) DESC, i.file_mtime DESC
         LIMIT 4`
      )
      .all(charRow.id, portraitId || -1) as Array<{
      id: number;
      content_hash: string;
      relative_path: string;
      is_uploaded_reference: number;
    }>;

    let extraCount = 0;
    for (const cImg of confirmedRows) {
      if (candidateSources.some((cs) => cs.contentHash === cImg.content_hash)) continue;
      if (extraCount >= 2) break;
      candidateSources.push({
        imageId: cImg.id,
        contentHash: cImg.content_hash,
        relativePath: cImg.relative_path,
        isUploadedRef: cImg.is_uploaded_reference,
        sourceKind: 'confirmed',
      });
      extraCount++;
    }

    for (const src of candidateSources) {
      const alreadyCached = hasExistingHashStmt.get(charRow.id, src.contentHash);
      if (alreadyCached) continue;

      const diskPath = resolveImageDiskPath({
        relative_path: src.relativePath,
        is_uploaded_reference: src.isUploadedRef,
      });
      if (!fs.existsSync(diskPath)) continue;

      try {
        const faces = await extractFaceEmbeddings(diskPath, src.sourceKind === 'portrait' ? 2 : 3);
        if (faces.length === 0) continue;
        // Skip multi-person confirmed gallery shots so group photos never pollute solo character embeddings
        if (src.sourceKind === 'confirmed' && faces.length > 1) continue;

        const bestFace = faces[0];
        upsertStmt.run(
          charRow.id,
          src.imageId,
          src.contentHash,
          src.sourceKind,
          encodeEmbeddingBase64(bestFace.embedding),
          bestFace.box.score
        );
      } catch (err) {
        console.warn(`Failed to extract face embedding for character #${charRow.id}:`, err);
      }
    }
  }

  const indexedCount = (
    db.prepare('SELECT COUNT(DISTINCT character_id) AS c FROM character_face_embeddings').get() as {
      c: number;
    }
  ).c;
  return indexedCount;
}

/**
 * Matches faces detected in an uploaded image Buffer against all cached character face embeddings.
 */
export async function matchFaceToCharacter(
  imageBuffer: Buffer,
  minSimilarity = DEFAULT_MIN_SIMILARITY
): Promise<{
  matched: boolean;
  characterId: number | null;
  characterName: string | null;
  similarity: number | null;
  facesDetected: number;
  indexedCharactersCount: number;
  bestCandidate: {
    characterId: number;
    characterName: string;
    similarity: number;
  } | null;
}> {
  const indexedCharactersCount = await syncCharacterFaceEmbeddings();
  if (indexedCharactersCount === 0) {
    return {
      matched: false,
      characterId: null,
      characterName: null,
      similarity: null,
      facesDetected: 0,
      indexedCharactersCount: 0,
      bestCandidate: null,
    };
  }

  const probeFaces = await extractFaceEmbeddings(imageBuffer, 5);
  if (probeFaces.length === 0) {
    return {
      matched: false,
      characterId: null,
      characterName: null,
      similarity: null,
      facesDetected: 0,
      indexedCharactersCount,
      bestCandidate: null,
    };
  }

  const refRows = db
    .prepare(
      `SELECT e.character_id, c.name AS character_name, e.embedding_b64
       FROM character_face_embeddings e
       JOIN characters c ON c.id = e.character_id`
    )
    .all() as Array<{
    character_id: number;
    character_name: string;
    embedding_b64: string;
  }>;

  // Group decoded reference embeddings by character ID
  const refsByChar = new Map<number, { name: string; vectors: Float32Array[] }>();
  for (const row of refRows) {
    let entry = refsByChar.get(row.character_id);
    if (!entry) {
      entry = { name: row.character_name, vectors: [] };
      refsByChar.set(row.character_id, entry);
    }
    entry.vectors.push(decodeEmbeddingBase64(row.embedding_b64));
  }

  let bestCandidate: {
    characterId: number;
    characterName: string;
    similarity: number;
  } | null = null;

  for (const probe of probeFaces) {
    for (const [charId, refEntry] of refsByChar.entries()) {
      let charBestSim = -1;
      for (const refVec of refEntry.vectors) {
        const sim = cosineSimilarity(probe.embedding, refVec);
        if (sim > charBestSim) charBestSim = sim;
      }

      if (!bestCandidate || charBestSim > bestCandidate.similarity) {
        bestCandidate = {
          characterId: charId,
          characterName: refEntry.name,
          similarity: Math.round(charBestSim * 1000) / 1000,
        };
      }
    }
  }

  const matched = Boolean(bestCandidate && bestCandidate.similarity >= minSimilarity);
  return {
    matched,
    characterId: matched && bestCandidate ? bestCandidate.characterId : null,
    characterName: matched && bestCandidate ? bestCandidate.characterName : null,
    similarity: bestCandidate ? bestCandidate.similarity : null,
    facesDetected: probeFaces.length,
    indexedCharactersCount,
    bestCandidate,
  };
}
