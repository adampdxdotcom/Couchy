/**
 * Prompt template interpolation, ComfyUI model inventory filtering, and default workflow resolution.
 */

import type { ModelInventoryItem } from './types';

export interface PromptInterpolationVars {
  characterName?: string;
  loraSummary?: string;
  theme?: string;
  count?: number;
  basePrompt?: string;
}

/**
 * Interpolates prompt template placeholders: {character}, {lora}, {theme}, {count}, {base_prompt}
 * and cleans up dangling commas or duplicate whitespace.
 */
export function interpolatePrompt(template: string, vars: PromptInterpolationVars): string {
  let result = template;
  result = result.replace(/\{character\}/gi, vars.characterName || 'subject');
  result = result.replace(/\{lora\}/gi, vars.loraSummary || '');
  result = result.replace(/\{theme\}/gi, vars.theme || '');
  if (vars.count !== undefined) {
    result = result.replace(/\{count\}/gi, String(vars.count));
  }
  if (vars.basePrompt !== undefined) {
    result = result.replace(/\{base_prompt\}/gi, vars.basePrompt);
  }
  return result
    .replace(/,\s*,/g, ',')
    .replace(/\s{2,}/g, ' ')
    .replace(/^,\s*|\s*,\s*$/g, '')
    .trim();
}

export interface ModelAvailabilityInfo {
  state: 'installed' | 'pending_import' | 'missing';
  label: string;
  colorClass: string;
  tooltip: string;
}

/**
 * Classifies a model or LoRA into ComfyUI-installed, downloaded locally (pending ComfyUI import),
 * or missing everywhere.
 */
export function getModelAvailabilityInfo(item: {
  isInstalled?: boolean;
  isDownloadedPendingImport?: boolean;
  downloadFilePath?: string | null;
}): ModelAvailabilityInfo {
  if (item.isInstalled) {
    return {
      state: 'installed',
      label: 'Installed',
      colorClass: 'text-emerald-400',
      tooltip: 'Verified in ComfyUI models directory / API',
    };
  }
  if (item.isDownloadedPendingImport || item.downloadFilePath) {
    return {
      state: 'pending_import',
      label: 'Not in ComfyUI',
      colorClass: 'text-amber-400',
      tooltip:
        'Downloaded locally, but not present in ComfyUI models folder yet (unavailable for generation).',
    };
  }
  return {
    state: 'missing',
    label: 'Missing',
    colorClass: 'text-rose-400',
    tooltip: 'Model file not found in ComfyUI models folder or local downloads',
  };
}

/**
 * Filters ComfyUI-installed diffusion checkpoints from model inventory and optional checkpoint list.
 */
export function filterDiffusionModels(
  models: ModelInventoryItem[] = [],
  checkpoints: string[] = []
): string[] {
  const set = new Set<string>(checkpoints);
  for (const m of models) {
    if (!m.isInstalled) continue;
    if (
      m.modelType === 'checkpoint' ||
      m.modelType === 'diffusion' ||
      m.modelType === 'other'
    ) {
      if (m.filename) set.add(m.filename);
    }
  }
  return Array.from(set).filter(Boolean).sort();
}

/**
 * Filters ComfyUI-installed LoRA model filenames from LoRA items and model inventory.
 */
export function filterLoraModels(
  loras: Array<{ filename?: string; name?: string; isInstalled?: boolean }> = [],
  models: ModelInventoryItem[] = []
): string[] {
  const set = new Set<string>();
  for (const l of loras) {
    if (l.isInstalled === false) continue;
    if (l.filename) set.add(l.filename);
    else if (l.name) set.add(l.name);
  }
  for (const m of models) {
    if (m.isInstalled && m.modelType === 'lora' && m.filename) {
      set.add(m.filename);
    }
  }
  return Array.from(set).filter(Boolean).sort();
}

/**
 * Filters ComfyUI-installed VAE model filenames.
 */
export function filterVaeModels(models: ModelInventoryItem[] = []): string[] {
  const set = new Set<string>();
  for (const m of models) {
    if (!m.isInstalled) continue;
    if (
      m.modelType === 'vae' ||
      m.filename.toLowerCase().includes('vae') ||
      m.modelType === 'other'
    ) {
      if (m.filename) set.add(m.filename);
    }
  }
  return Array.from(set).filter(Boolean).sort();
}

/**
 * Filters ComfyUI-installed CLIP / text-encoder model filenames.
 */
export function filterClipModels(models: ModelInventoryItem[] = []): string[] {
  const set = new Set<string>();
  for (const m of models) {
    if (!m.isInstalled) continue;
    if (
      m.filename.toLowerCase().includes('clip') ||
      m.filename.toLowerCase().includes('qwen') ||
      m.filename.toLowerCase().includes('t5') ||
      m.modelType === 'other' ||
      m.modelType === 'embedding'
    ) {
      if (m.filename) set.add(m.filename);
    }
  }
  return Array.from(set).filter(Boolean).sort();
}

/**
 * Resolves the primary default workflow from a collection prioritizing:
 * 1. isDefault && hasApiWorkflow
 * 2. isDefault
 * 3. hasApiWorkflow
 * 4. First available workflow
 */
export function resolveDefaultWorkflow<
  T extends { id: number; isDefault?: boolean; hasApiWorkflow?: boolean }
>(workflows: T[] = []): T | null {
  if (!workflows || workflows.length === 0) return null;
  return (
    workflows.find((w) => w.isDefault && w.hasApiWorkflow) ||
    workflows.find((w) => w.isDefault) ||
    workflows.find((w) => w.hasApiWorkflow) ||
    workflows[0] ||
    null
  );
}
