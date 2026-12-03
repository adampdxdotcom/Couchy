import fs from 'fs';
import type Database from 'better-sqlite3';
import { db } from '../db.ts';
import { logger } from '../logger.ts';
import { resolveServerWorkflowPath } from './workflowPaths.ts';

/**
 * Canonical `_meta.title` hook tags used by Couchy to locate editable nodes inside
 * built-in ComfyUI API workflows without depending on fragile numeric node IDs.
 */
export const COUCHY_NODE_TAGS = {
  PROMPT: 'COUCHY:PROMPT',
  NEGATIVE_PROMPT: 'COUCHY:NEGATIVE_PROMPT',
  TRIGGER: 'COUCHY:TRIGGER',
  MODEL: 'COUCHY:MODEL',
  CLIP: 'COUCHY:CLIP',
  VAE: 'COUCHY:VAE',
  LORAS: 'COUCHY:LORAS',
  ENABLE_LORA: 'COUCHY:ENABLE_LORA',
  REFINE_PROMPT: 'COUCHY:REFINE_PROMPT',
  SAMPLER: 'COUCHY:SAMPLER',
  SEED: 'COUCHY:SEED',
  STEPS: 'COUCHY:STEPS',
  RESOLUTION: 'COUCHY:RESOLUTION',
  UPSCALE_SWITCH: 'COUCHY:UPSCALE_SWITCH',
  UPSCALE_SCALE: 'COUCHY:UPSCALE_SCALE',
  UPSCALE_MODEL: 'COUCHY:UPSCALE_MODEL',
  SAVE_IMAGE: 'COUCHY:SAVE_IMAGE',
} as const;

export type CouchyNodeTag = (typeof COUCHY_NODE_TAGS)[keyof typeof COUCHY_NODE_TAGS];

export interface BuiltInWorkflowCapabilities {
  supportsNegativePrompt: boolean;
  supportsInlineUpscale: boolean;
  baseMpCap: number;
  defaultSteps: number;
}

export interface BuiltInWorkflowDefinition {
  id: string;
  workflowHash: string;
  name: string;
  description: string;
  fileName: string;
  baseModelFamily: string;
  requiredComfyNodes: string[];
  requiredTags: CouchyNodeTag[];
  capabilities: BuiltInWorkflowCapabilities;
}

/**
 * Lightweight per-workflow user preferences persisted in `app_settings` so the
 * JSON file on disk stays the structural source of truth while user defaults survive restarts.
 */
export interface BuiltInWorkflowPreferences {
  modelName?: string;
  clipName?: string;
  vaeName?: string;
  upscaleModelName?: string;
  aspectRatio?: string;
  megapixels?: number;
  steps?: number;
  cfg?: number;
  samplerName?: string;
  scheduler?: string;
  filenamePrefix?: string;
  refinePrompt?: boolean;
  enableLora?: boolean;
  powerLoras?: Array<{ on: boolean; lora: string; strength: number }>;
}

/**
 * Registry of all code-owned studio workflows. To support a new model family in the future:
 * 1) Title its hook nodes `COUCHY:*` in ComfyUI and export API JSON into `src/server/workflows/`.
 * 2) Append a compact definition entry below.
 */
export const BUILT_IN_WORKFLOWS: BuiltInWorkflowDefinition[] = [
  {
    id: 'krea2_turbo',
    workflowHash: 'default-krea2-turbo-workflow',
    name: 'Krea2_turbo Studio Workflow (Default)',
    description:
      'Built-in Krea2_turbo workflow using COUCHY:* node hooks with conditional inline 4x-ESRGAN upscaling (>3.0 MP), multi-LoRA stacking, and ResolutionSelector.',
    fileName: 'primary_workflow.json',
    baseModelFamily: 'Krea 2',
    requiredComfyNodes: [
      'Power Lora Loader (rgthree)',
      'ResolutionSelector',
      'ComfySwitchNode',
      'TextGenerate',
    ],
    requiredTags: [
      COUCHY_NODE_TAGS.PROMPT,
      COUCHY_NODE_TAGS.MODEL,
      COUCHY_NODE_TAGS.SAMPLER,
      COUCHY_NODE_TAGS.RESOLUTION,
    ],
    capabilities: {
      supportsNegativePrompt: false,
      supportsInlineUpscale: true,
      baseMpCap: 3.0,
      defaultSteps: 10,
    },
  },
];

const PREFS_KEY_PREFIX = 'workflow_prefs:';

/** Finds a built-in workflow definition by its stable `workflow_hash`. */
export function getBuiltInWorkflowByHash(
  workflowHash: string | null | undefined
): BuiltInWorkflowDefinition | null {
  if (!workflowHash) return null;
  return BUILT_IN_WORKFLOWS.find((w) => w.workflowHash === workflowHash) ?? null;
}

/**
 * Matches a node in a ComfyUI API graph by its `_meta.title` tag (case-insensitive).
 * Allows optional trailing notes like `"COUCHY:PROMPT (User Prompt)"`.
 */
export function findNodeEntryByTag(
  graph: Record<string, any> | null | undefined,
  tag: CouchyNodeTag
): [string, Record<string, any>] | null {
  if (!graph || typeof graph !== 'object') return null;
  const upperTag = tag.toUpperCase();
  for (const [nodeId, node] of Object.entries(graph)) {
    if (!node || typeof node !== 'object') continue;
    const rawTitle = String(node._meta?.title || '').trim().toUpperCase();
    if (!rawTitle) continue;
    if (
      rawTitle === upperTag ||
      rawTitle.startsWith(`${upperTag} `) ||
      rawTitle.startsWith(`${upperTag}(`) ||
      rawTitle.startsWith(`${upperTag}-`) ||
      rawTitle.startsWith(`${upperTag}:`)
    ) {
      return [nodeId, node];
    }
  }
  return null;
}

/**
 * Resolves a node entry by `COUCHY:*` tag first, then falls back to a safe `class_type`/input predicate.
 */
export function resolveWorkflowNodeEntry(
  graph: Record<string, any> | null | undefined,
  tag: CouchyNodeTag,
  fallbackPredicate?: (node: Record<string, any>, nodeId: string) => boolean
): [string, Record<string, any>] | null {
  const byTag = findNodeEntryByTag(graph, tag);
  if (byTag) return byTag;
  if (!graph || !fallbackPredicate) return null;
  for (const [nodeId, node] of Object.entries(graph)) {
    if (!node || typeof node !== 'object') continue;
    if (fallbackPredicate(node, nodeId)) {
      return [nodeId, node];
    }
  }
  return null;
}

/** Loads a fresh clone of a built-in workflow JSON directly from disk. */
export function loadBuiltInWorkflowDiskGraph(
  def: BuiltInWorkflowDefinition
): Record<string, any> | null {
  const diskPath = resolveServerWorkflowPath(def.fileName);
  if (!fs.existsSync(diskPath)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(diskPath, 'utf-8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed.nodes)) {
      return parsed;
    }
  } catch {
    // Ignore malformed JSON here; startup validator surfaces the error explicitly
  }
  return null;
}

/** Reads lightweight user defaults for a built-in workflow from `app_settings`. */
export function getBuiltInWorkflowPreferences(
  workflowHash: string,
  targetDb: Database.Database = db
): BuiltInWorkflowPreferences {
  try {
    const row = targetDb
      .prepare('SELECT value FROM app_settings WHERE key = ?')
      .get(`${PREFS_KEY_PREFIX}${workflowHash}`) as { value: string } | undefined;
    if (!row?.value) return {};
    const parsed = JSON.parse(row.value);
    return parsed && typeof parsed === 'object' ? (parsed as BuiltInWorkflowPreferences) : {};
  } catch {
    return {};
  }
}

/** Merges and persists lightweight user defaults for a built-in workflow in `app_settings`. */
export function saveBuiltInWorkflowPreferences(
  workflowHash: string,
  patch: Partial<BuiltInWorkflowPreferences>,
  targetDb: Database.Database = db
): BuiltInWorkflowPreferences {
  const current = getBuiltInWorkflowPreferences(workflowHash, targetDb);
  const next: BuiltInWorkflowPreferences = { ...current, ...patch };
  targetDb
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`
    )
    .run(`${PREFS_KEY_PREFIX}${workflowHash}`, JSON.stringify(next));
  return next;
}

/** Extracts user-editable preference overrides from a workflow graph using `COUCHY:*` tags. */
export function extractPreferencesFromGraph(
  graph: Record<string, any>
): BuiltInWorkflowPreferences {
  const prefs: BuiltInWorkflowPreferences = {};

  const modelEntry = resolveWorkflowNodeEntry(
    graph,
    COUCHY_NODE_TAGS.MODEL,
    (n) =>
      String(n.class_type || '').includes('UNETLoader') ||
      String(n.class_type || '').includes('CheckpointLoader')
  );
  if (modelEntry?.[1]?.inputs) {
    const raw = modelEntry[1].inputs.unet_name ?? modelEntry[1].inputs.ckpt_name;
    if (typeof raw === 'string' && raw.trim()) prefs.modelName = raw.trim();
  }

  const clipEntry = resolveWorkflowNodeEntry(
    graph,
    COUCHY_NODE_TAGS.CLIP,
    (n) => String(n.class_type || '').includes('CLIPLoader')
  );
  if (typeof clipEntry?.[1]?.inputs?.clip_name === 'string' && clipEntry[1].inputs.clip_name.trim()) {
    prefs.clipName = clipEntry[1].inputs.clip_name.trim();
  }

  const vaeEntry = resolveWorkflowNodeEntry(
    graph,
    COUCHY_NODE_TAGS.VAE,
    (n) => String(n.class_type || '').includes('VAELoader')
  );
  if (typeof vaeEntry?.[1]?.inputs?.vae_name === 'string' && vaeEntry[1].inputs.vae_name.trim()) {
    prefs.vaeName = vaeEntry[1].inputs.vae_name.trim();
  }

  const upscalerEntry = resolveWorkflowNodeEntry(
    graph,
    COUCHY_NODE_TAGS.UPSCALE_MODEL,
    (n) => n.class_type === 'UpscaleModelLoader'
  );
  if (
    typeof upscalerEntry?.[1]?.inputs?.model_name === 'string' &&
    upscalerEntry[1].inputs.model_name.trim()
  ) {
    prefs.upscaleModelName = upscalerEntry[1].inputs.model_name.trim();
  }

  const resEntry = resolveWorkflowNodeEntry(
    graph,
    COUCHY_NODE_TAGS.RESOLUTION,
    (n) => n.class_type === 'ResolutionSelector'
  );
  if (resEntry?.[1]?.inputs) {
    if (typeof resEntry[1].inputs.aspect_ratio === 'string' && resEntry[1].inputs.aspect_ratio.trim()) {
      prefs.aspectRatio = resEntry[1].inputs.aspect_ratio.trim();
    }
    const mp = Number(resEntry[1].inputs.megapixels);
    if (Number.isFinite(mp) && mp > 0) prefs.megapixels = mp;
  }

  const samplerEntry = resolveWorkflowNodeEntry(
    graph,
    COUCHY_NODE_TAGS.SAMPLER,
    (n) => String(n.class_type || '').includes('KSampler')
  );
  if (samplerEntry?.[1]?.inputs) {
    const s = samplerEntry[1].inputs;
    if (Number.isFinite(Number(s.steps)) && Number(s.steps) > 0) prefs.steps = Math.round(Number(s.steps));
    if (Number.isFinite(Number(s.cfg)) && Number(s.cfg) >= 0) prefs.cfg = Number(s.cfg);
    if (typeof s.sampler_name === 'string' && s.sampler_name.trim()) prefs.samplerName = s.sampler_name.trim();
    if (typeof s.scheduler === 'string' && s.scheduler.trim()) prefs.scheduler = s.scheduler.trim();
  }

  const saveEntry = resolveWorkflowNodeEntry(
    graph,
    COUCHY_NODE_TAGS.SAVE_IMAGE,
    (n) => n.class_type === 'SaveImage'
  );
  if (
    typeof saveEntry?.[1]?.inputs?.filename_prefix === 'string' &&
    saveEntry[1].inputs.filename_prefix.trim()
  ) {
    prefs.filenamePrefix = saveEntry[1].inputs.filename_prefix.trim();
  }

  const refineEntry = findNodeEntryByTag(graph, COUCHY_NODE_TAGS.REFINE_PROMPT);
  if (typeof refineEntry?.[1]?.inputs?.value === 'boolean') {
    prefs.refinePrompt = refineEntry[1].inputs.value;
  }

  const enableLoraEntry = findNodeEntryByTag(graph, COUCHY_NODE_TAGS.ENABLE_LORA);
  if (typeof enableLoraEntry?.[1]?.inputs?.value === 'boolean') {
    prefs.enableLora = enableLoraEntry[1].inputs.value;
  }

  const loraEntry = resolveWorkflowNodeEntry(
    graph,
    COUCHY_NODE_TAGS.LORAS,
    (n) =>
      String(n.class_type || '').toLowerCase().includes('power lora loader') ||
      Boolean(n.inputs?.PowerLoraLoaderHeaderWidget)
  );
  if (loraEntry?.[1]?.inputs) {
    const loraEntries = Object.entries(loraEntry[1].inputs)
      .filter(([k, v]) => /^lora_\d+$/i.test(k) && v && typeof v === 'object' && (v as any).lora)
      .sort(([a], [b]) => Number(a.replace(/\D+/g, '')) - Number(b.replace(/\D+/g, '')))
      .map(([, v]) => ({
        on: Boolean((v as any).on),
        lora: String((v as any).lora),
        strength: Number.isFinite(Number((v as any).strength)) ? Number((v as any).strength) : 1.0,
      }));
    if (loraEntries.length > 0) {
      prefs.powerLoras = loraEntries;
    }
  }

  return prefs;
}

/** Overlays saved user preferences onto a fresh disk workflow graph via `COUCHY:*` tags. */
export function applyPreferencesToGraph(
  graph: Record<string, any>,
  prefs: BuiltInWorkflowPreferences
): Record<string, any> {
  if (prefs.modelName !== undefined) {
    const entry = resolveWorkflowNodeEntry(
      graph,
      COUCHY_NODE_TAGS.MODEL,
      (n) =>
        String(n.class_type || '').includes('UNETLoader') ||
        String(n.class_type || '').includes('CheckpointLoader')
    );
    if (entry?.[1]?.inputs) {
      const field = 'unet_name' in entry[1].inputs ? 'unet_name' : 'ckpt_name';
      entry[1].inputs[field] = prefs.modelName;
    }
  }

  if (prefs.clipName) {
    const entry = resolveWorkflowNodeEntry(
      graph,
      COUCHY_NODE_TAGS.CLIP,
      (n) => String(n.class_type || '').includes('CLIPLoader')
    );
    if (entry?.[1]?.inputs && 'clip_name' in entry[1].inputs) {
      entry[1].inputs.clip_name = prefs.clipName;
    }
  }

  if (prefs.vaeName) {
    const entry = resolveWorkflowNodeEntry(
      graph,
      COUCHY_NODE_TAGS.VAE,
      (n) => String(n.class_type || '').includes('VAELoader')
    );
    if (entry?.[1]?.inputs && 'vae_name' in entry[1].inputs) {
      entry[1].inputs.vae_name = prefs.vaeName;
    }
  }

  if (prefs.upscaleModelName) {
    const entry = resolveWorkflowNodeEntry(
      graph,
      COUCHY_NODE_TAGS.UPSCALE_MODEL,
      (n) => n.class_type === 'UpscaleModelLoader'
    );
    if (entry?.[1]?.inputs && 'model_name' in entry[1].inputs) {
      entry[1].inputs.model_name = prefs.upscaleModelName;
    }
  }

  if (prefs.aspectRatio !== undefined || prefs.megapixels !== undefined) {
    const entry = resolveWorkflowNodeEntry(
      graph,
      COUCHY_NODE_TAGS.RESOLUTION,
      (n) => n.class_type === 'ResolutionSelector'
    );
    if (entry?.[1]?.inputs) {
      if (prefs.aspectRatio && 'aspect_ratio' in entry[1].inputs) {
        entry[1].inputs.aspect_ratio = prefs.aspectRatio;
      }
      if (typeof prefs.megapixels === 'number' && 'megapixels' in entry[1].inputs) {
        entry[1].inputs.megapixels = prefs.megapixels;
      }
    }
  }

  if (
    prefs.steps !== undefined ||
    prefs.cfg !== undefined ||
    prefs.samplerName !== undefined ||
    prefs.scheduler !== undefined
  ) {
    const entry = resolveWorkflowNodeEntry(
      graph,
      COUCHY_NODE_TAGS.SAMPLER,
      (n) => String(n.class_type || '').includes('KSampler')
    );
    if (entry?.[1]?.inputs) {
      if (typeof prefs.steps === 'number' && 'steps' in entry[1].inputs) {
        entry[1].inputs.steps = prefs.steps;
      }
      if (typeof prefs.cfg === 'number' && 'cfg' in entry[1].inputs) {
        entry[1].inputs.cfg = prefs.cfg;
      }
      if (prefs.samplerName && 'sampler_name' in entry[1].inputs) {
        entry[1].inputs.sampler_name = prefs.samplerName;
      }
      if (prefs.scheduler && 'scheduler' in entry[1].inputs) {
        entry[1].inputs.scheduler = prefs.scheduler;
      }
    }
  }

  if (prefs.filenamePrefix) {
    const entry = resolveWorkflowNodeEntry(
      graph,
      COUCHY_NODE_TAGS.SAVE_IMAGE,
      (n) => n.class_type === 'SaveImage'
    );
    if (entry?.[1]?.inputs && 'filename_prefix' in entry[1].inputs) {
      entry[1].inputs.filename_prefix = prefs.filenamePrefix;
    }
  }

  if (typeof prefs.refinePrompt === 'boolean') {
    const entry = findNodeEntryByTag(graph, COUCHY_NODE_TAGS.REFINE_PROMPT);
    if (entry?.[1]?.inputs && 'value' in entry[1].inputs) {
      entry[1].inputs.value = prefs.refinePrompt;
    }
  }

  if (typeof prefs.enableLora === 'boolean') {
    const entry = findNodeEntryByTag(graph, COUCHY_NODE_TAGS.ENABLE_LORA);
    if (entry?.[1]?.inputs && 'value' in entry[1].inputs) {
      entry[1].inputs.value = prefs.enableLora;
    }
  }

  if (Array.isArray(prefs.powerLoras)) {
    const entry = resolveWorkflowNodeEntry(
      graph,
      COUCHY_NODE_TAGS.LORAS,
      (n) =>
        String(n.class_type || '').toLowerCase().includes('power lora loader') ||
        Boolean(n.inputs?.PowerLoraLoaderHeaderWidget)
    );
    if (entry?.[1]?.inputs) {
      for (const key of Object.keys(entry[1].inputs)) {
        if (/^lora_\d+$/i.test(key)) delete entry[1].inputs[key];
      }
      prefs.powerLoras.forEach((item, idx) => {
        entry[1].inputs[`lora_${idx + 1}`] = item;
      });
    }
  }

  return graph;
}

export interface WorkflowValidationIssue {
  workflowId: string;
  fileName: string;
  errors: string[];
}

/**
 * Startup sanity check: validates every built-in workflow JSON file on disk
 * to verify all required `COUCHY:*` tags exist with valid input objects.
 */
export function validateBuiltInWorkflows(
  definitions: BuiltInWorkflowDefinition[] = BUILT_IN_WORKFLOWS
): WorkflowValidationIssue[] {
  const issues: WorkflowValidationIssue[] = [];

  for (const def of definitions) {
    const errors: string[] = [];
    const graph = loadBuiltInWorkflowDiskGraph(def);
    if (!graph) {
      errors.push(`Missing or invalid API workflow JSON file: ${def.fileName}`);
    } else {
      for (const requiredTag of def.requiredTags) {
        const match = findNodeEntryByTag(graph, requiredTag);
        if (!match) {
          errors.push(`Missing required hook tag "${requiredTag}" in ${def.fileName}`);
        } else if (!match[1].inputs || typeof match[1].inputs !== 'object') {
          errors.push(`Hook node "${requiredTag}" (#${match[0]}) has no valid inputs object`);
        }
      }
    }

    if (errors.length > 0) {
      issues.push({ workflowId: def.id, fileName: def.fileName, errors });
      logger.error('Workflows', `Built-in workflow "${def.id}" failed validation: ${errors.join('; ')}`);
    }
  }

  if (issues.length === 0) {
    logger.info(
      'Workflows',
      `Verified ${definitions.length} built-in workflow template(s) from disk (${definitions.map((d) => d.id).join(', ')})`
    );
  }

  return issues;
}
