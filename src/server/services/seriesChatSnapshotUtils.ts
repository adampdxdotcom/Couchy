import { db } from '../db.ts';
import type { QuickGenChatMessage } from '../../shared/types.ts';
import { formatImageAspectRatio, normalizeResolutionSelectorRatio } from '../../shared/utils.ts';
import type { EditableGenerationParams } from './workflowCompilerService.ts';

export interface InspectorSeriesAttachOptions {
  sourcePrompt?: string | null;
  nextPrompt?: string | null;
  changedStats?: string[];
  noteOverride?: string | null;
}

interface StoredMetaRow {
  checkpoint_name: string | null;
  vae_name: string | null;
  seed: string | null;
  steps: number | null;
  cfg: number | null;
  sampler: string | null;
  scheduler: string | null;
  denoise: number | null;
  batch_size: number | null;
  width: number | null;
  height: number | null;
}

interface StoredLoraRow {
  lora_name: string;
  model_strength: number;
  clip_strength: number;
}

function normalizeModelBasename(raw: string | null | undefined): string {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/\\/g, '/');
  if (!cleaned) return '';
  return (cleaned.split('/').pop() || cleaned).toLowerCase();
}

function formatNum(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return Number.isInteger(val) ? String(val) : String(Math.round(val * 1000) / 1000);
}

function numbersDiffer(a: number | null | undefined, b: number | null | undefined): boolean {
  const aValid = a !== null && a !== undefined && Number.isFinite(a);
  const bValid = b !== null && b !== undefined && Number.isFinite(b);
  if (!aValid && !bValid) return false;
  if (aValid !== bValid) return true;
  return Math.abs(Number(a) - Number(b)) > 1e-4;
}

/**
 * Compares Inspector-submitted generation parameters and LoRAs against the source image's
 * stored metadata and returns concise human-readable labels for any stats that changed.
 */
export function describeInspectorParamChanges(
  sourceImageId: number | undefined,
  next: {
    loras?: Array<{ loraName: string; modelStrength: number; clipStrength?: number }>;
    generationParams?: EditableGenerationParams;
  }
): string[] {
  if (!sourceImageId || sourceImageId <= 0) return [];

  const changed: string[] = [];
  const meta = db
    .prepare(
      `SELECT im.checkpoint_name, im.vae_name, im.seed, im.steps, im.cfg, im.sampler, im.scheduler, im.denoise, im.batch_size,
              i.width, i.height
       FROM image_metadata im
       JOIN images i ON i.id = im.image_id
       WHERE im.image_id = ?`
    )
    .get(sourceImageId) as StoredMetaRow | undefined;

  const gp = next.generationParams;
  if (gp && meta) {
    const nextSeed = String(gp.seed ?? '').trim();
    const prevSeed = String(meta.seed ?? '').trim();
    if (nextSeed && nextSeed !== prevSeed) {
      changed.push('Seed');
    }

    if (gp.steps !== null && gp.steps !== undefined && numbersDiffer(meta.steps, gp.steps)) {
      changed.push(
        meta.steps !== null ? `Steps (${formatNum(meta.steps)} → ${formatNum(gp.steps)})` : `Steps (${formatNum(gp.steps)})`
      );
    }

    if (gp.cfg !== null && gp.cfg !== undefined && numbersDiffer(meta.cfg, gp.cfg)) {
      changed.push(
        meta.cfg !== null ? `CFG (${formatNum(meta.cfg)} → ${formatNum(gp.cfg)})` : `CFG (${formatNum(gp.cfg)})`
      );
    }

    const nextSampler = (gp.sampler ?? '').trim();
    const prevSampler = (meta.sampler ?? '').trim();
    if (nextSampler && nextSampler.toLowerCase() !== prevSampler.toLowerCase()) {
      changed.push(prevSampler ? `Sampler (${prevSampler} → ${nextSampler})` : `Sampler (${nextSampler})`);
    }

    const nextScheduler = (gp.scheduler ?? '').trim();
    const prevScheduler = (meta.scheduler ?? '').trim();
    if (nextScheduler && nextScheduler.toLowerCase() !== prevScheduler.toLowerCase()) {
      changed.push(
        prevScheduler ? `Scheduler (${prevScheduler} → ${nextScheduler})` : `Scheduler (${nextScheduler})`
      );
    }

    if (gp.denoise !== null && gp.denoise !== undefined && numbersDiffer(meta.denoise ?? 1, gp.denoise)) {
      changed.push(`Denoise (${formatNum(meta.denoise ?? 1)} → ${formatNum(gp.denoise)})`);
    }

    if (
      gp.batchSize !== null &&
      gp.batchSize !== undefined &&
      numbersDiffer(meta.batch_size ?? 1, gp.batchSize)
    ) {
      changed.push(`Batch (${formatNum(meta.batch_size ?? 1)} → ${formatNum(gp.batchSize)})`);
    }

    const nextCkpt = normalizeModelBasename(gp.checkpointName);
    const prevCkpt = normalizeModelBasename(meta.checkpoint_name);
    if (nextCkpt && nextCkpt !== prevCkpt) {
      changed.push('Base Model');
    }

    const nextVae = normalizeModelBasename(gp.vaeName);
    const prevVae = normalizeModelBasename(meta.vae_name);
    if (nextVae && nextVae !== prevVae) {
      changed.push('VAE');
    }

    if (typeof gp.aspectRatio === 'string' && gp.aspectRatio.trim()) {
      const normalizedNext = normalizeResolutionSelectorRatio(gp.aspectRatio.trim());
      const nextShort = normalizedNext.split(' ')[0];
      const prevShort =
        meta.width && meta.height ? formatImageAspectRatio(meta.width, meta.height) : '';
      if (nextShort && nextShort !== prevShort) {
        changed.push(
          prevShort ? `Aspect Ratio (${prevShort} → ${nextShort})` : `Aspect Ratio (${nextShort})`
        );
      }
    }
  }

  if (Array.isArray(next.loras)) {
    const prevRows = db
      .prepare(
        `SELECT lora_name, model_strength, clip_strength
         FROM image_loras
         WHERE image_id = ?`
      )
      .all(sourceImageId) as StoredLoraRow[];

    const normalizeLoraList = (
      items: Array<{ name: string; modelStrength: number; clipStrength: number }>
    ) =>
      items
        .map((it) => ({
          key: normalizeModelBasename(it.name),
          m: Math.round(Number(it.modelStrength ?? 1) * 100) / 100,
          c: Math.round(Number(it.clipStrength ?? it.modelStrength ?? 1) * 100) / 100,
        }))
        .filter((it) => Boolean(it.key))
        .sort((a, b) => a.key.localeCompare(b.key));

    const prevNorm = normalizeLoraList(
      prevRows.map((r) => ({
        name: r.lora_name,
        modelStrength: r.model_strength,
        clipStrength: r.clip_strength,
      }))
    );
    const nextNorm = normalizeLoraList(
      next.loras.map((l) => ({
        name: l.loraName,
        modelStrength: l.modelStrength,
        clipStrength: l.clipStrength ?? l.modelStrength,
      }))
    );

    const lorasChanged =
      prevNorm.length !== nextNorm.length ||
      prevNorm.some(
        (p, idx) =>
          p.key !== nextNorm[idx]?.key ||
          Math.abs(p.m - nextNorm[idx].m) > 0.005 ||
          Math.abs(p.c - nextNorm[idx].c) > 0.005
      );

    if (lorasChanged) {
      changed.push('LoRAs');
    }
  }

  return changed;
}

/**
 * Appends Inspector prompt updates and/or UI-only stats-change notes (excluded from LLM Agent context)
 * onto an existing series conversation snapshot.
 */
export function buildUpdatedSeriesChatSnapshot(params: {
  baseMessages: QuickGenChatMessage[];
  derivedImageId: number;
  sourcePrompt?: string | null;
  nextPrompt?: string | null;
  changedStats?: string[];
  noteOverride?: string | null;
  origin?: 'inspector' | 'quickgen';
}): string | null {
  const {
    baseMessages,
    derivedImageId,
    sourcePrompt,
    nextPrompt,
    changedStats = [],
    noteOverride,
    origin = 'inspector',
  } = params;

  const messages: QuickGenChatMessage[] = [...baseMessages];

  if (noteOverride && noteOverride.trim()) {
    messages.push({
      id: `inspector-stats-${derivedImageId}`,
      role: 'assistant',
      content: noteOverride.trim(),
      excludeFromAgent: true,
    });
    return JSON.stringify(messages);
  }

  const cleanNextPrompt = (nextPrompt || '').trim();
  const lastProposal = [...messages]
    .reverse()
    .find((m) => !m.excludeFromAgent && Boolean(m.proposedPrompt?.trim()));
  const lastKnownPrompt = (lastProposal?.proposedPrompt || sourcePrompt || '').trim();
  const promptChanged = Boolean(cleanNextPrompt) && cleanNextPrompt !== lastKnownPrompt;

  if (promptChanged) {
    messages.push({
      id: `${origin}-prompt-${derivedImageId}`,
      role: 'assistant',
      content:
        origin === 'quickgen'
          ? 'Prompt submitted from Quick Gen:'
          : 'Updated prompt from Inspector:',
      proposedPrompt: cleanNextPrompt,
      submitted: true,
    });
  }

  const cleanStats = changedStats.map((s) => s.trim()).filter(Boolean);
  if (cleanStats.length > 0) {
    messages.push({
      id: `inspector-stats-${derivedImageId}`,
      role: 'assistant',
      content: `Stats changed in Inspector: ${cleanStats.join(', ')}`,
      excludeFromAgent: true,
    });
  } else if (!promptChanged && origin === 'inspector') {
    messages.push({
      id: `inspector-stats-${derivedImageId}`,
      role: 'assistant',
      content: 'Re-ran workflow in Inspector',
      excludeFromAgent: true,
    });
  }

  return messages.length > 0 ? JSON.stringify(messages) : null;
}
