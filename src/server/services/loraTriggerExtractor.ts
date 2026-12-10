import fs from 'fs';
import path from 'path';
import { db } from '../db.ts';

export type TriggerWordSource = 'stored' | 'header' | 'filename' | 'none';

export interface SuggestedTriggerWordResult {
  triggerWord: string;
  source: TriggerWordSource;
}

const GENERIC_CAPTION_TAGS = new Set([
  '1girl',
  '1boy',
  'solo',
  'woman',
  'man',
  'person',
  'portrait',
  'photo',
  'photograph',
  'photography',
  'realistic',
  'photorealistic',
  'looking at viewer',
  'looking_at_viewer',
  'smile',
  'smiling',
  'upper body',
  'upper_body',
  'close-up',
  'closeup',
  'high quality',
  'masterpiece',
  'best quality',
  'detailed',
  'indoors',
  'outdoors',
  'standing',
  'sitting',
  'female',
  'male',
  'adult',
]);

/**
 * Reads only the lightweight JSON `__metadata__` block from a `.safetensors` file header
 * without loading tensor weights into memory.
 */
export function readSafetensorsMetadataHeader(
  filePath: string
): Record<string, unknown> | null {
  try {
    if (!filePath || !filePath.toLowerCase().endsWith('.safetensors')) return null;
    if (!fs.existsSync(filePath)) return null;

    const fd = fs.openSync(filePath, 'r');
    try {
      const lenBuf = Buffer.alloc(8);
      if (fs.readSync(fd, lenBuf, 0, 8, 0) < 8) return null;

      const headerLenBig = lenBuf.readBigUInt64LE(0);
      // Guard against corrupt or unexpectedly huge headers (> 4 MB)
      if (headerLenBig <= 2n || headerLenBig > 4n * 1024n * 1024n) return null;

      const headerLen = Number(headerLenBig);
      const headerBuf = Buffer.alloc(headerLen);
      if (fs.readSync(fd, headerBuf, 0, headerLen, 8) < headerLen) return null;

      const parsed = JSON.parse(headerBuf.toString('utf8')) as Record<string, unknown>;
      const meta = parsed?.__metadata__;
      return meta && typeof meta === 'object' ? (meta as Record<string, unknown>) : null;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return null;
  }
}

/** Parses a string or JSON string-array metadata value into its first non-empty trigger phrase. */
function pickFirstMetaPhrase(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('[')) {
    try {
      const arr = JSON.parse(trimmed);
      if (Array.isArray(arr)) {
        const first = arr.find((v) => typeof v === 'string' && v.trim().length > 0);
        if (typeof first === 'string') return first.trim();
      }
    } catch {
      // Fall through to plain string handling
    }
  }

  const firstComma = trimmed
    .split(',')
    .map((s) => s.trim())
    .find(Boolean);
  return firstComma || null;
}

/**
 * Extracts a likely trigger phrase from `.safetensors` `__metadata__` fields
 * (`modelspec.trigger_phrase`, `trigger_word(s)`, or Kohya `ss_tag_frequency`).
 */
export function extractTriggerWordFromSafetensorsMeta(
  meta: Record<string, unknown> | null | undefined
): string | null {
  if (!meta || typeof meta !== 'object') return null;

  const explicit =
    pickFirstMetaPhrase(meta['modelspec.trigger_phrase']) ||
    pickFirstMetaPhrase(meta.trigger_word) ||
    pickFirstMetaPhrase(meta.trigger_words);
  if (explicit) return explicit;

  // Check Kohya ss_tag_frequency (repeat-folder name or highest-frequency non-generic tag)
  if (typeof meta.ss_tag_frequency === 'string') {
    try {
      const freqObj = JSON.parse(meta.ss_tag_frequency) as Record<string, Record<string, number>>;
      const tagCounts = new Map<string, number>();

      for (const bucket of Object.values(freqObj || {})) {
        if (!bucket || typeof bucket !== 'object') continue;
        for (const [rawTag, count] of Object.entries(bucket)) {
          if (typeof count !== 'number' || count <= 0) continue;
          const clean = rawTag.trim();
          if (!clean || clean.length > 48) continue;
          if (GENERIC_CAPTION_TAGS.has(clean.toLowerCase())) continue;
          tagCounts.set(clean, (tagCounts.get(clean) ?? 0) + count);
        }
      }

      const ranked = Array.from(tagCounts.entries()).sort((a, b) => b[1] - a[1]);
      if (ranked.length > 0 && ranked[0][0].split(/\s+/).length <= 4) {
        return ranked[0][0];
      }

      // Fall back to Kohya repeat-folder key (e.g. "10_xbilliex") when tags were generic
      for (const bucketKey of Object.keys(freqObj || {})) {
        const match = /^\d+_(.+)$/.exec(bucketKey.trim());
        if (match && match[1]) {
          const candidate = match[1].trim();
          if (candidate && !GENERIC_CAPTION_TAGS.has(candidate.toLowerCase())) {
            return candidate;
          }
        }
      }
    } catch {
      // Ignore malformed ss_tag_frequency JSON
    }
  }

  return null;
}

/** Derives a clean trigger fallback from a LoRA filename (e.g. "chars/xbilliex.safetensors" -> "xbilliex"). */
export function deriveFilenameStemTrigger(filename: string): string {
  const base = path.basename(filename.replace(/\\/g, '/')).trim();
  return base.replace(/\.(safetensors|ckpt|pt|pth|bin|gguf|sft)$/i, '').trim();
}

/**
 * Resolves the best trigger word for a LoRA using a 3-tier priority:
 * 1. Stored DB `models.trigger_word`
 * 2. Local `.safetensors` header metadata
 * 3. Clean filename stem fallback
 */
export function suggestTriggerWordForLora(loraFilename: string): SuggestedTriggerWordResult {
  const cleanFilename = loraFilename.trim();
  if (!cleanFilename) {
    return { triggerWord: '', source: 'none' };
  }

  const row = db
    .prepare(
      `SELECT trigger_word, file_path, download_file_path
       FROM models
       WHERE LOWER(filename) = LOWER(?)
       LIMIT 1`
    )
    .get(cleanFilename) as
    | {
        trigger_word: string | null;
        file_path: string | null;
        download_file_path: string | null;
      }
    | undefined;

  if (row?.trigger_word?.trim()) {
    return { triggerWord: row.trigger_word.trim(), source: 'stored' };
  }

  const candidatePaths = [row?.file_path, row?.download_file_path].filter(
    (p): p is string => Boolean(p && p.trim())
  );
  for (const filePath of candidatePaths) {
    const meta = readSafetensorsMetadataHeader(filePath);
    const extracted = extractTriggerWordFromSafetensorsMeta(meta);
    if (extracted) {
      return { triggerWord: extracted, source: 'header' };
    }
  }

  const stem = deriveFilenameStemTrigger(cleanFilename);
  if (stem) {
    return { triggerWord: stem, source: 'filename' };
  }

  return { triggerWord: '', source: 'none' };
}
