import { db } from '../../db.ts';
import type { QuickGenChatMessage } from '../../../shared/types.ts';

export interface PrimaryIterativeSeriesRow {
  series_id: number;
  step_order: number;
  max_step: number;
  chat_snapshot_json: string | null;
}

/**
 * Safely parses a JSON-serialized QuickGenChatMessage array stored on an iteration step.
 */
export function parseChatSnapshot(raw: string | null | undefined): QuickGenChatMessage[] {
  if (!raw || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (m) =>
          m &&
          (m.role === 'user' || m.role === 'assistant') &&
          typeof m.content === 'string'
      )
      .map((m, idx) => ({
        id: typeof m.id === 'string' && m.id ? m.id : `msg-${idx}`,
        role: m.role as 'user' | 'assistant',
        content: m.content,
        proposedPrompt: typeof m.proposedPrompt === 'string' ? m.proposedPrompt : null,
        selectedLoras: Array.isArray(m.selectedLoras)
          ? m.selectedLoras.map(String).filter(Boolean)
          : undefined,
        excludedLoras: Array.isArray(m.excludedLoras)
          ? m.excludedLoras.map(String).filter(Boolean)
          : undefined,
        ...(m.submitted === true ? { submitted: true } : {}),
        ...(m.excludeFromAgent === true ? { excludeFromAgent: true } : {}),
      }));
  } catch {
    return [];
  }
}

/**
 * Builds a seed conversation snapshot from a standalone image's positive prompt
 * when a non-conversation image becomes step 0 of a new series.
 */
export function buildSeedSnapshotFromImage(imageId: number): string | null {
  const row = db
    .prepare('SELECT positive_prompt FROM image_metadata WHERE image_id = ?')
    .get(imageId) as { positive_prompt?: string | null } | undefined;
  const prompt = (row?.positive_prompt || '').trim();
  if (!prompt) return null;
  const seedMessages: QuickGenChatMessage[] = [
    {
      id: `seed-${imageId}`,
      role: 'assistant',
      content: 'Starting prompt from original image:',
      proposedPrompt: prompt,
      submitted: true,
    },
  ];
  return JSON.stringify(seedMessages);
}

/**
 * Finds the primary iterative series containing `imageId` (never matching `multi_shot` sets),
 * preferring stacks where `imageId` is the latest step.
 */
export function findPrimaryIterativeSeriesForImage(
  imageId: number
): PrimaryIterativeSeriesRow | undefined {
  return db
    .prepare(
      `SELECT isi.series_id, isi.step_order, isi.chat_snapshot_json,
              (SELECT MAX(step_order) FROM image_series_items WHERE series_id = isi.series_id) AS max_step
       FROM image_series_items isi
       JOIN image_series s ON s.id = isi.series_id
       WHERE isi.image_id = ?
         AND COALESCE(s.series_kind, 'iterative') != 'multi_shot'
       ORDER BY (isi.step_order = max_step) DESC, isi.series_id DESC
       LIMIT 1`
    )
    .get(imageId) as PrimaryIterativeSeriesRow | undefined;
}

/**
 * Returns the most recent non-empty `chat_snapshot_json` stored on a series.
 */
export function getLatestSeriesChatSnapshot(seriesId: number): string | null {
  const row = db
    .prepare(
      `SELECT chat_snapshot_json
       FROM image_series_items
       WHERE series_id = ?
         AND chat_snapshot_json IS NOT NULL
         AND TRIM(chat_snapshot_json) != ''
       ORDER BY step_order DESC
       LIMIT 1`
    )
    .get(seriesId) as { chat_snapshot_json: string | null } | undefined;
  return row?.chat_snapshot_json ?? null;
}
