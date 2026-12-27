import fs from 'fs';
import path from 'path';
import { db } from '../../db.ts';
import { appConfig } from '../../config.ts';
import type {
  CharacterReactivateResult,
  CharacterRetireLoraCandidate,
  CharacterRetirePreview,
  CharacterRetireResult,
} from '../../../shared/types.ts';
import { invalidateInstalledModelsCache } from '../civitai/models/civitaiModelEnrichmentService.ts';
import { startRedownloadMissingModels } from '../modelRedownloadService.ts';
import { getCharacterProfileById } from './characterProfileService.ts';

const ALLOWED_MODEL_EXTENSIONS = new Set(['.safetensors', '.pt', '.ckpt', '.bin']);

interface LinkedLoraDbRow {
  linkId: number;
  loraName: string;
  linkCategory: string | null;
  modelId: number | null;
  modelName: string | null;
  modelFilename: string | null;
  modelCategory: string | null;
  filePath: string | null;
  downloadFilePath: string | null;
  isInstalled: number;
  downloadUrl: string | null;
  civitaiId: string | null;
  civitaiVersionId: string | null;
  civitaiUrl: string | null;
  hfRepoId: string | null;
}

interface ResolvedRetireCandidate extends CharacterRetireLoraCandidate {
  diskPaths: string[];
}

/** Returns the normalized safe model directories within which LoRA file deletion is permitted. */
function getSafeModelBaseDirs(): string[] {
  const dirs = [appConfig.comfyuiModelsDir, appConfig.downloadsDir, appConfig.localModelsDir]
    .filter((d): d is string => Boolean(d && d.trim()))
    .map((d) => path.resolve(d));
  return Array.from(new Set(dirs));
}

/**
 * Verifies a candidate path is an actual model file strictly confined inside a configured
 * model/download directory (guards against path traversal and unintended deletions).
 */
function isSafeDeletableModelPath(candidatePath: string, safeBaseDirs: string[]): boolean {
  if (!candidatePath || !candidatePath.trim()) return false;
  const resolved = path.resolve(candidatePath);
  const ext = path.extname(resolved).toLowerCase();
  if (!ALLOWED_MODEL_EXTENSIONS.has(ext)) return false;

  const isInsideSafeDir = safeBaseDirs.some(
    (baseDir) => resolved.startsWith(baseDir + path.sep)
  );
  if (!isInsideSafeDir) return false;

  try {
    return fs.existsSync(resolved) && fs.lstatSync(resolved).isFile();
  } catch {
    return false;
  }
}

/** Collects all verified on-disk file paths for a linked LoRA within safe model directories. */
function collectSafeExistingLoraPaths(
  row: LinkedLoraDbRow,
  safeBaseDirs: string[]
): { diskPaths: string[]; totalBytes: number } {
  const rawFilename = (row.modelFilename || row.loraName || '').trim();
  const safeBaseName = path.basename(rawFilename);
  const rawCandidates = [
    row.filePath,
    row.downloadFilePath,
    safeBaseName ? path.join(appConfig.comfyuiModelsDir, 'loras', safeBaseName) : null,
    safeBaseName ? path.join(appConfig.downloadsDir, 'loras', safeBaseName) : null,
  ].filter((p): p is string => Boolean(p && p.trim()));

  const uniquePaths = new Set<string>();
  let totalBytes = 0;
  for (const candidate of rawCandidates) {
    if (!isSafeDeletableModelPath(candidate, safeBaseDirs)) continue;
    const resolved = path.resolve(candidate);
    if (uniquePaths.has(resolved)) continue;
    try {
      const st = fs.statSync(resolved);
      if (st.isFile() && st.size > 0) {
        uniquePaths.add(resolved);
        totalBytes += st.size;
      }
    } catch {
      // Ignore transient stat failure
    }
  }

  return { diskPaths: Array.from(uniquePaths), totalBytes };
}

/** Checks whether a LoRA has a recoverable Civitai or Hugging Face download source. */
function detectRedownloadProvider(
  row: LinkedLoraDbRow,
  latestJob: { provider: string; source_url: string | null } | undefined
): 'civitai' | 'huggingface' | null {
  const url = String(row.downloadUrl || latestJob?.source_url || '').toLowerCase();
  if (
    row.civitaiVersionId ||
    row.civitaiId ||
    row.civitaiUrl ||
    url.includes('civitai.com') ||
    url.includes('civitai.red') ||
    latestJob?.provider === 'civitai'
  ) {
    return 'civitai';
  }
  if (row.hfRepoId || url.includes('huggingface.co') || latestJob?.provider === 'huggingface') {
    return 'huggingface';
  }
  return null;
}

/** Resolves all linked LoRAs for a character, separating exclusive character LoRAs from shared/non-character ones. */
function resolveCharacterRetireCandidates(characterId: number): {
  characterName: string;
  confirmedImageCount: number;
  exclusive: ResolvedRetireCandidate[];
  sharedOrSkipped: ResolvedRetireCandidate[];
} {
  const charRow = db
    .prepare('SELECT id, name FROM characters WHERE id = ?')
    .get(characterId) as { id: number; name: string } | undefined;
  if (!charRow) {
    throw new Error('Character not found');
  }

  const imgCountRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM image_characters ic
       JOIN images i ON i.content_hash = ic.image_content_hash AND i.is_missing = 0
       WHERE ic.character_id = ? AND ic.status = 'confirmed'`
    )
    .get(characterId) as { cnt?: number } | undefined;

  const linkedRows = db
    .prepare(
      `SELECT
         cl.id AS linkId,
         cl.lora_name AS loraName,
         cl.lora_category AS linkCategory,
         m.id AS modelId,
         m.name AS modelName,
         m.filename AS modelFilename,
         m.lora_category AS modelCategory,
         m.file_path AS filePath,
         m.download_file_path AS downloadFilePath,
         COALESCE(m.is_installed, 0) AS isInstalled,
         m.download_url AS downloadUrl,
         m.civitai_id AS civitaiId,
         m.civitai_version_id AS civitaiVersionId,
         m.civitai_url AS civitaiUrl,
         m.hf_repo_id AS hfRepoId
       FROM character_loras cl
       LEFT JOIN models m ON m.id = cl.model_id OR LOWER(m.filename) = LOWER(cl.lora_name)
       WHERE cl.character_id = ?
       GROUP BY cl.id
       ORDER BY cl.lora_name ASC`
    )
    .all(characterId) as LinkedLoraDbRow[];

  const safeBaseDirs = getSafeModelBaseDirs();

  // Pre-load latest Civitai/HF download jobs by lowercase basename for fallback source lookup
  const jobs = db
    .prepare(
      `SELECT destination_path, provider, source_url
       FROM download_jobs
       WHERE provider IN ('civitai', 'huggingface')
       ORDER BY id DESC`
    )
    .all() as Array<{ destination_path: string | null; provider: string; source_url: string | null }>;
  const latestJobByFile = new Map<string, { provider: string; source_url: string | null }>();
  for (const job of jobs) {
    const fname = path.basename(String(job.destination_path || '')).toLowerCase();
    if (fname && !latestJobByFile.has(fname)) {
      latestJobByFile.set(fname, { provider: job.provider, source_url: job.source_url });
    }
  }

  const findOtherActiveCharsStmt = db.prepare(
    `SELECT DISTINCT c.name
     FROM character_loras cl
     JOIN characters c ON c.id = cl.character_id
     WHERE c.id != ?
       AND COALESCE(c.is_retired, 0) = 0
       AND (
         (? IS NOT NULL AND cl.model_id = ?)
         OR LOWER(cl.lora_name) = LOWER(?)
       )
     ORDER BY c.name ASC`
  );

  const exclusive: ResolvedRetireCandidate[] = [];
  const sharedOrSkipped: ResolvedRetireCandidate[] = [];
  const seenKeys = new Set<string>();

  for (const row of linkedRows) {
    const filename = (row.modelFilename || row.loraName || '').trim();
    if (!filename) continue;
    const dedupeKey = row.modelId ? `m:${row.modelId}` : `f:${filename.toLowerCase()}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const otherActiveNames = (
      findOtherActiveCharsStmt.all(characterId, row.modelId, row.modelId, filename) as Array<{
        name: string;
      }>
    ).map((r) => r.name);

    const effectiveCategory = (row.modelCategory || row.linkCategory || 'character').toLowerCase();
    const isCharacterCategory = effectiveCategory === 'character' || effectiveCategory === 'unclassified';
    const isSharedWithOtherActiveCharacter = otherActiveNames.length > 0;

    const { diskPaths, totalBytes } = collectSafeExistingLoraPaths(row, safeBaseDirs);
    const latestJob = latestJobByFile.get(path.basename(filename).toLowerCase());
    const provider = detectRedownloadProvider(row, latestJob);

    const candidate: ResolvedRetireCandidate = {
      modelId: row.modelId,
      filename,
      modelName: row.modelName || filename.replace(/\.(safetensors|pt|ckpt|bin)$/i, ''),
      isInstalledOnDisk: diskPaths.length > 0,
      fileSizeBytes: totalBytes,
      canRedownload: provider !== null,
      provider,
      isSharedWithOtherActiveCharacter,
      sharedCharacterNames: otherActiveNames,
      diskPaths,
    };

    if (isCharacterCategory && !isSharedWithOtherActiveCharacter) {
      exclusive.push(candidate);
    } else {
      sharedOrSkipped.push(candidate);
    }
  }

  return {
    characterName: charRow.name,
    confirmedImageCount: Number(imgCountRow?.cnt || 0),
    exclusive,
    sharedOrSkipped,
  };
}

/**
 * Returns a safe dry-run summary of what retiring a character will hide and optionally delete,
 * including disk space savings and whether each exclusive LoRA can be re-downloaded later.
 */
export function getCharacterRetirePreview(characterId: number): CharacterRetirePreview {
  const { characterName, confirmedImageCount, exclusive, sharedOrSkipped } =
    resolveCharacterRetireCandidates(characterId);

  const stripPaths = ({ diskPaths: _diskPaths, ...rest }: ResolvedRetireCandidate): CharacterRetireLoraCandidate => rest;
  const exclusiveLoras = exclusive.map(stripPaths);
  const sharedOrSkippedLoras = sharedOrSkipped.map(stripPaths);
  const totalDeletableBytes = exclusive.reduce((sum, item) => sum + item.fileSizeBytes, 0);
  const allExclusiveCanRedownload =
    exclusive.length === 0 || exclusive.every((item) => !item.isInstalledOnDisk || item.canRedownload);

  return {
    characterId,
    characterName,
    confirmedImageCount,
    exclusiveLoras,
    sharedOrSkippedLoras,
    totalDeletableBytes,
    allExclusiveCanRedownload,
  };
}

/**
 * Retires a character: marks `is_retired = 1`, hides exclusive character LoRA(s), and optionally
 * deletes their verified on-disk `.safetensors` files while preserving photos and redownload metadata.
 */
export function retireCharacter(
  characterId: number,
  options?: { deleteLoraFiles?: boolean }
): CharacterRetireResult {
  const deleteLoraFiles = Boolean(options?.deleteLoraFiles);
  const { exclusive, sharedOrSkipped } = resolveCharacterRetireCandidates(characterId);
  const safeBaseDirs = getSafeModelBaseDirs();

  const hiddenLoraFilenames: string[] = [];
  const deletedLoraFiles: string[] = [];
  let freedBytes = 0;

  // Delete verified model files on disk before updating DB flags so DB stays truthful
  const deletedModelKeys = new Set<string>();
  if (deleteLoraFiles) {
    for (const item of exclusive) {
      let deletedAny = false;
      for (const filePath of item.diskPaths) {
        if (!isSafeDeletableModelPath(filePath, safeBaseDirs)) continue;
        try {
          const st = fs.statSync(filePath);
          fs.unlinkSync(filePath);
          freedBytes += st.size;
          deletedAny = true;
        } catch {
          // Leave model marked installed if unlink failed
        }
      }
      if (deletedAny) {
        deletedLoraFiles.push(item.filename);
        deletedModelKeys.add(item.filename.toLowerCase());
      }
    }
  }

  const hideModelByIdStmt = db.prepare(`UPDATE models SET is_hidden = 1 WHERE id = ?`);
  const hideModelByNameStmt = db.prepare(
    `UPDATE models SET is_hidden = 1 WHERE LOWER(filename) = LOWER(?)`
  );
  const markUninstalledByIdStmt = db.prepare(
    `UPDATE models SET is_installed = 0, file_path = NULL, download_file_path = NULL WHERE id = ?`
  );
  const markUninstalledByNameStmt = db.prepare(
    `UPDATE models SET is_installed = 0, file_path = NULL, download_file_path = NULL WHERE LOWER(filename) = LOWER(?)`
  );

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE characters
       SET is_retired = 1,
           retired_at = datetime('now'),
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(characterId);

    for (const item of exclusive) {
      if (item.modelId) {
        hideModelByIdStmt.run(item.modelId);
        if (deletedModelKeys.has(item.filename.toLowerCase())) {
          markUninstalledByIdStmt.run(item.modelId);
        }
      } else {
        hideModelByNameStmt.run(item.filename);
        if (deletedModelKeys.has(item.filename.toLowerCase())) {
          markUninstalledByNameStmt.run(item.filename);
        }
      }
      hiddenLoraFilenames.push(item.filename);
    }
  });
  tx();

  invalidateInstalledModelsCache();

  const updated = getCharacterProfileById(characterId);
  if (!updated) {
    throw new Error('Character not found after retirement');
  }

  return {
    character: updated,
    hiddenLoraFilenames,
    deletedLoraFiles,
    freedBytes,
    skippedSharedLoras: sharedOrSkipped.map((item) => item.filename),
  };
}

/**
 * Reactivates a retired character: clears `is_retired`, unhides their associated character LoRA(s),
 * and queues background redownloads for any missing LoRA files that have Civitai/HF metadata.
 */
export function reactivateCharacter(
  characterId: number,
  options?: {
    redownloadMissingLoras?: boolean;
    startRedownloadFn?: (options?: {
      onlyJobId?: number | null;
      onlyFilename?: string | null;
    }) => { queuedCount: number; jobs: Array<{ id: number }> };
  }
): CharacterReactivateResult {
  const redownloadMissingLoras = options?.redownloadMissingLoras !== false;
  const startRedownload = options?.startRedownloadFn ?? startRedownloadMissingModels;

  const { exclusive, sharedOrSkipped } = resolveCharacterRetireCandidates(characterId);
  const candidateLoras = [...exclusive, ...sharedOrSkipped];

  const unhiddenLoraFilenames: string[] = [];
  const unhideByIdStmt = db.prepare(`UPDATE models SET is_hidden = 0 WHERE id = ?`);
  const unhideByNameStmt = db.prepare(
    `UPDATE models SET is_hidden = 0 WHERE LOWER(filename) = LOWER(?)`
  );

  const tx = db.transaction(() => {
    db.prepare(
      `UPDATE characters
       SET is_retired = 0,
           retired_at = NULL,
           updated_at = datetime('now')
       WHERE id = ?`
    ).run(characterId);

    for (const item of candidateLoras) {
      if (item.modelId) {
        unhideByIdStmt.run(item.modelId);
      } else {
        unhideByNameStmt.run(item.filename);
      }
      unhiddenLoraFilenames.push(item.filename);
    }
  });
  tx();

  invalidateInstalledModelsCache();

  let queuedRedownloadCount = 0;
  const queuedRedownloadFilenames: string[] = [];
  const unavailableRedownloadFilenames: string[] = [];

  if (redownloadMissingLoras) {
    for (const item of candidateLoras) {
      if (item.isInstalledOnDisk) continue;
      if (!item.canRedownload) {
        unavailableRedownloadFilenames.push(item.filename);
        continue;
      }
      const res = startRedownload({ onlyFilename: item.filename });
      if (res.queuedCount > 0) {
        queuedRedownloadCount += res.queuedCount;
        queuedRedownloadFilenames.push(item.filename);
      } else {
        unavailableRedownloadFilenames.push(item.filename);
      }
    }
  }

  const updated = getCharacterProfileById(characterId);
  if (!updated) {
    throw new Error('Character not found after reactivation');
  }

  return {
    character: updated,
    unhiddenLoraFilenames,
    queuedRedownloadCount,
    queuedRedownloadFilenames,
    unavailableRedownloadFilenames,
  };
}
