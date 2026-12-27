import path from 'path';
import { db } from '../../../db.ts';
import type {
  ExternalModelFileOption,
  ExternalModelInstalledInfo,
  ExternalModelSearchResult,
  LoraCategory,
  ModelType,
} from '../../../../shared/types.ts';

export interface InstalledModelRecord {
  id: number;
  name: string;
  filename: string;
  model_type: string;
  lora_category: string | null;
  sha256_hash: string | null;
  autov2_hash: string | null;
  civitai_version_id: string | null;
  default_model_strength: number | null;
  default_clip_strength: number | null;
  trigger_word: string | null;
  nickname: string | null;
}

export interface IndexedInstalledModel extends InstalledModelRecord {
  stemFilename: string;
  stemName: string;
  stemNickname: string | null;
  alnumFilename: string;
  alnumName: string;
}

interface InstalledModelsIndex {
  allRows: IndexedInstalledModel[];
  visibleRows: IndexedInstalledModel[];
  visibleLoras: IndexedInstalledModel[];
  visibleBases: IndexedInstalledModel[];
  bySha256: Map<string, IndexedInstalledModel>;
  byAutoV2: Map<string, IndexedInstalledModel>;
  byVersionId: Map<string, IndexedInstalledModel>;
  byFilename: Map<string, IndexedInstalledModel>;
}

let cachedInstalledModelsIndex: InstalledModelsIndex | null = null;

/** Normalizes a model filename or display name to a lowercase stem without extension. */
export function normalizeModelStem(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .pop()!
    .replace(/\.(safetensors|pt|ckpt|pth|bin|gguf|sft)$/i, '')
    .toLowerCase();
}

function normalizeModelAlnum(raw: string): string {
  return normalizeModelStem(raw).replace(/[^a-z0-9]/g, '');
}

/**
 * Invalidates the cached in-memory index of installed `models` rows.
 * Must be called after any sync, download, visibility toggle, hash update, or cleanup on `models`.
 */
export function invalidateInstalledModelsCache(): void {
  cachedInstalledModelsIndex = null;
}

function getInstalledModelsIndex(): InstalledModelsIndex {
  if (cachedInstalledModelsIndex) {
    return cachedInstalledModelsIndex;
  }

  const rawRows = db
    .prepare(
      `SELECT id, name, filename, model_type, lora_category, sha256_hash, autov2_hash, civitai_version_id,
              default_model_strength, default_clip_strength, trigger_word, nickname, is_hidden
       FROM models
       WHERE is_installed = 1`
    )
    .all() as Array<InstalledModelRecord & { is_hidden: number }>;

  const allRows: IndexedInstalledModel[] = [];
  const visibleRows: IndexedInstalledModel[] = [];
  const visibleLoras: IndexedInstalledModel[] = [];
  const visibleBases: IndexedInstalledModel[] = [];
  const bySha256 = new Map<string, IndexedInstalledModel>();
  const byAutoV2 = new Map<string, IndexedInstalledModel>();
  const byVersionId = new Map<string, IndexedInstalledModel>();
  const byFilename = new Map<string, IndexedInstalledModel>();

  for (const r of rawRows) {
    const indexed: IndexedInstalledModel = {
      id: r.id,
      name: r.name,
      filename: r.filename,
      model_type: r.model_type,
      lora_category: r.lora_category,
      sha256_hash: r.sha256_hash,
      autov2_hash: r.autov2_hash,
      civitai_version_id: r.civitai_version_id,
      default_model_strength: r.default_model_strength,
      default_clip_strength: r.default_clip_strength,
      trigger_word: r.trigger_word,
      nickname: r.nickname,
      stemFilename: normalizeModelStem(r.filename),
      stemName: normalizeModelStem(r.name),
      stemNickname: r.nickname ? normalizeModelStem(r.nickname) : null,
      alnumFilename: normalizeModelAlnum(r.filename),
      alnumName: normalizeModelAlnum(r.name),
    };

    allRows.push(indexed);
    if (indexed.sha256_hash) bySha256.set(indexed.sha256_hash.trim().toUpperCase(), indexed);
    if (indexed.autov2_hash) byAutoV2.set(indexed.autov2_hash.trim().toUpperCase(), indexed);
    if (indexed.civitai_version_id) {
      byVersionId.set(String(indexed.civitai_version_id).trim(), indexed);
    }
    if (indexed.filename) {
      byFilename.set(path.basename(indexed.filename).trim().toLowerCase(), indexed);
    }

    if (!r.is_hidden) {
      visibleRows.push(indexed);
      if (indexed.model_type === 'lora') {
        visibleLoras.push(indexed);
      } else if (indexed.model_type === 'diffusion' || indexed.model_type === 'checkpoint') {
        visibleBases.push(indexed);
      }
    }
  }

  cachedInstalledModelsIndex = {
    allRows,
    visibleRows,
    visibleLoras,
    visibleBases,
    bySha256,
    byAutoV2,
    byVersionId,
    byFilename,
  };
  return cachedInstalledModelsIndex;
}

/**
 * Returns cached installed `models` rows for Downloader annotations or Quick Gen URL imports.
 */
export function loadInstalledModelsForMatching(options?: {
  excludeHidden?: boolean;
}): IndexedInstalledModel[] {
  const index = getInstalledModelsIndex();
  return options?.excludeHidden ? index.visibleRows : index.allRows;
}

/**
 * Returns pre-partitioned visible LoRA and Base Model buckets from the cached index.
 */
export function getVisibleInstalledModelBuckets(): {
  loras: IndexedInstalledModel[];
  bases: IndexedInstalledModel[];
} {
  const index = getInstalledModelsIndex();
  return { loras: index.visibleLoras, bases: index.visibleBases };
}

/**
 * Matches a single Civitai resource candidate against a list of installed local models
 * by Civitai version ID, SHA-256/AutoV2 hash, stem, or alphanumeric fallback.
 */
export function findInstalledModelMatch<T extends InstalledModelRecord>(
  candidate: { versionId: string | null; name: string; hash: string | null },
  installedRows: T[]
): T | null {
  if (candidate.versionId) {
    const byVer = installedRows.find(
      (r) => r.civitai_version_id && String(r.civitai_version_id).trim() === candidate.versionId
    );
    if (byVer) return byVer;
  }

  if (candidate.hash) {
    const h = candidate.hash.trim().toLowerCase();
    const byHash = installedRows.find(
      (r) =>
        (r.autov2_hash && r.autov2_hash.toLowerCase() === h) ||
        (r.sha256_hash && r.sha256_hash.toLowerCase().startsWith(h))
    );
    if (byHash) return byHash;
  }

  const candStem = normalizeModelStem(candidate.name);
  const candAlnum = normalizeModelAlnum(candidate.name);
  if (!candStem && !candAlnum) return null;

  const exactStem = installedRows.find((r) => {
    const idx = r as unknown as Partial<IndexedInstalledModel>;
    const fStem = idx.stemFilename ?? normalizeModelStem(r.filename);
    const nStem = idx.stemName ?? normalizeModelStem(r.name);
    const nickStem =
      idx.stemNickname !== undefined
        ? idx.stemNickname
        : r.nickname
        ? normalizeModelStem(r.nickname)
        : null;
    return fStem === candStem || nStem === candStem || nickStem === candStem;
  });
  if (exactStem) return exactStem;

  if (candAlnum.length >= 4) {
    return (
      installedRows.find((r) => {
        const idx = r as unknown as Partial<IndexedInstalledModel>;
        const fAlnum = idx.alnumFilename ?? normalizeModelAlnum(r.filename);
        const nAlnum = idx.alnumName ?? normalizeModelAlnum(r.name);
        return fAlnum === candAlnum || nAlnum === candAlnum;
      }) || null
    );
  }

  return null;
}

function buildMatchedInstalledInfo(
  model: IndexedInstalledModel,
  reason: NonNullable<ExternalModelInstalledInfo['installedMatchReason']>,
  annotatedFiles?: ExternalModelFileOption[]
): ExternalModelInstalledInfo & { availableFiles?: ExternalModelFileOption[] } {
  return {
    isInstalled: true,
    isPartiallyInstalled: false,
    installedModelId: model.id,
    installedFilename: model.filename,
    installedModelType: model.model_type as ModelType,
    installedLoraCategory: (model.lora_category as LoraCategory) || 'unclassified',
    installedMatchReason: reason,
    ...(annotatedFiles ? { availableFiles: annotatedFiles } : {}),
  };
}

function matchSingleFileToIndex(
  file: Pick<ExternalModelFileOption, 'sha256Hash' | 'filename'>,
  index: InstalledModelsIndex
): ExternalModelInstalledInfo {
  if (file.sha256Hash) {
    const h = file.sha256Hash.trim().toUpperCase();
    const m = index.bySha256.get(h) || index.byAutoV2.get(h.slice(0, 10));
    if (m) {
      return {
        isInstalled: true,
        installedModelId: m.id,
        installedFilename: m.filename,
        installedModelType: m.model_type as ModelType,
        installedLoraCategory: (m.lora_category as LoraCategory) || 'unclassified',
        installedMatchReason: 'hash',
      };
    }
  }

  if (file.filename) {
    const m = index.byFilename.get(path.basename(file.filename).trim().toLowerCase());
    if (m) {
      return {
        isInstalled: true,
        installedModelId: m.id,
        installedFilename: m.filename,
        installedModelType: m.model_type as ModelType,
        installedLoraCategory: (m.lora_category as LoraCategory) || 'unclassified',
        installedMatchReason: 'filename',
      };
    }
  }

  return {
    isInstalled: false,
    installedModelId: null,
    installedFilename: null,
    installedModelType: null,
    installedLoraCategory: null,
    installedMatchReason: null,
  };
}

/**
 * Annotates individual repository/version weight files with local installation match metadata.
 */
export function annotateInstalledFileOptions(
  files: ExternalModelFileOption[]
): ExternalModelFileOption[] {
  if (!files || files.length === 0) return files;
  const index = getInstalledModelsIndex();
  if (index.allRows.length === 0) return files;
  return files.map((file) => ({
    ...file,
    ...matchSingleFileToIndex(file, index),
  }));
}

/**
 * Annotates search results (and each nested version/file option) with local installation matches
 * checked against SHA-256 hash, Civitai version ID, and filename using the cached model index.
 */
export function annotateInstalledSearchResults(
  items: ExternalModelSearchResult[]
): ExternalModelSearchResult[] {
  if (!items || items.length === 0) return items;

  const index = getInstalledModelsIndex();
  const { allRows, bySha256, byAutoV2, byVersionId, byFilename } = index;
  if (allRows.length === 0) return items;

  const resolveMatch = (entry: {
    provider?: ExternalModelSearchResult['provider'];
    sha256Hash?: string | null;
    versionId?: string | null;
    filename?: string | null;
    availableFiles?: ExternalModelFileOption[];
  }): ExternalModelInstalledInfo & { availableFiles?: ExternalModelFileOption[] } => {
    const annotatedFiles = entry.availableFiles
      ? entry.availableFiles.map((f) => ({ ...f, ...matchSingleFileToIndex(f, index) }))
      : undefined;

    // Multi-file Hugging Face repos are component bundles: track partial vs full installation per file
    if (entry.provider === 'huggingface' && annotatedFiles && annotatedFiles.length > 1) {
      const installedMatches = annotatedFiles.filter((f) => f.isInstalled);
      const installedFilesCount = installedMatches.length;
      const totalFilesCount = annotatedFiles.length;
      const firstMatch = installedMatches[0] || null;
      const isFullyInstalled = installedFilesCount === totalFilesCount;
      const isPartiallyInstalled = installedFilesCount > 0 && !isFullyInstalled;

      return {
        isInstalled: isFullyInstalled,
        isPartiallyInstalled,
        installedFilesCount,
        totalFilesCount,
        installedModelId: firstMatch?.installedModelId ?? null,
        installedFilename: firstMatch?.installedFilename ?? null,
        installedModelType: firstMatch?.installedModelType ?? null,
        installedLoraCategory: firstMatch?.installedLoraCategory ?? null,
        installedMatchReason: firstMatch?.installedMatchReason ?? null,
        availableFiles: annotatedFiles,
      };
    }

    const hashes = new Set<string>();
    if (entry.sha256Hash) hashes.add(entry.sha256Hash.trim().toUpperCase());
    for (const f of annotatedFiles || []) {
      if (f.sha256Hash) hashes.add(f.sha256Hash.trim().toUpperCase());
    }

    for (const h of hashes) {
      const m = bySha256.get(h) || byAutoV2.get(h.slice(0, 10));
      if (m) return buildMatchedInstalledInfo(m, 'hash', annotatedFiles);
    }

    if (entry.versionId) {
      const m = byVersionId.get(String(entry.versionId).trim());
      if (m) return buildMatchedInstalledInfo(m, 'version_id', annotatedFiles);
    }

    if (entry.filename) {
      const m = byFilename.get(path.basename(entry.filename).trim().toLowerCase());
      if (m) return buildMatchedInstalledInfo(m, 'filename', annotatedFiles);
    }

    return {
      isInstalled: false,
      isPartiallyInstalled: false,
      installedModelId: null,
      installedFilename: null,
      installedModelType: null,
      installedLoraCategory: null,
      installedMatchReason: null,
      ...(annotatedFiles ? { availableFiles: annotatedFiles } : {}),
    };
  };

  return items.map((item) => {
    const annotatedVersions = item.availableVersions?.map((v) => ({
      ...v,
      ...resolveMatch({
        provider: item.provider,
        sha256Hash: v.sha256Hash,
        versionId: v.versionId,
        filename: v.filename,
        availableFiles: v.availableFiles,
      }),
    }));

    return {
      ...item,
      ...resolveMatch(item),
      ...(annotatedVersions ? { availableVersions: annotatedVersions } : {}),
    };
  });
}
