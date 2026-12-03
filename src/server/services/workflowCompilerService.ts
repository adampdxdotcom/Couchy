import fs from 'fs';
import { db } from '../db.ts';
import {
  COUCHY_NODE_TAGS,
  applyPreferencesToGraph,
  findNodeEntryByTag,
  getBuiltInWorkflowByHash,
  getBuiltInWorkflowPreferences,
  loadBuiltInWorkflowDiskGraph,
  resolveWorkflowNodeEntry,
} from '../workflows/builtInWorkflowRegistry.ts';
import { resolveServerWorkflowPath } from '../workflows/workflowPaths.ts';
import {
  normalizeResolutionSelectorRatio,
  type GenerationLoraSelection,
} from '../../shared/types.ts';

const UPSCALE_WORKFLOW_PATH = resolveServerWorkflowPath('upscale_workflow.json');

/** Writes a string into the first matching text-like field on a node's inputs. */
function writeFirstStringField(
  inputs: Record<string, any>,
  fields: string[],
  value: string
): boolean {
  for (const field of fields) {
    if (field in inputs && typeof inputs[field] === 'string') {
      inputs[field] = value;
      return true;
    }
  }
  return false;
}

/** Locates the diffusion model loader node (COUCHY:MODEL tag or UNET/Checkpoint fallback). */
function findModelNode(graph: Record<string, any>): Record<string, any> | null {
  const entry = resolveWorkflowNodeEntry(
    graph,
    COUCHY_NODE_TAGS.MODEL,
    (n) =>
      String(n.class_type || '').includes('UNETLoader') ||
      String(n.class_type || '').includes('CheckpointLoader')
  );
  return entry?.[1] ?? null;
}

/** Locates the VAE loader node (COUCHY:VAE tag or VAELoader fallback). */
function findVaeNode(graph: Record<string, any>): Record<string, any> | null {
  const entry = resolveWorkflowNodeEntry(
    graph,
    COUCHY_NODE_TAGS.VAE,
    (n) =>
      String(n.class_type || '').includes('VAELoader') ||
      Boolean(n.inputs && 'vae_name' in n.inputs)
  );
  return entry?.[1] ?? null;
}

/** Locates the sampler node (COUCHY:SAMPLER tag or KSampler/SamplerCustom fallback). */
function findSamplerNode(graph: Record<string, any>): Record<string, any> | null {
  const entry = resolveWorkflowNodeEntry(
    graph,
    COUCHY_NODE_TAGS.SAMPLER,
    (n) =>
      String(n.class_type || '').includes('KSampler') ||
      String(n.class_type || '').includes('SamplerCustom')
  );
  return entry?.[1] ?? null;
}

/** Locates the resolution/latent node (COUCHY:RESOLUTION tag or ResolutionSelector/EmptyLatent fallback). */
function findResolutionNode(graph: Record<string, any>): Record<string, any> | null {
  const entry = resolveWorkflowNodeEntry(
    graph,
    COUCHY_NODE_TAGS.RESOLUTION,
    (n) =>
      n.class_type === 'ResolutionSelector' ||
      Boolean(n.inputs && 'aspect_ratio' in n.inputs) ||
      /Empty.*Latent/i.test(String(n.class_type || ''))
  );
  return entry?.[1] ?? null;
}

/** Locates a rgthree Power Lora Loader node (COUCHY:LORAS tag or Power Lora Loader fallback). */
function findPowerLoraNode(graph: Record<string, any>): Record<string, any> | null {
  const entry = resolveWorkflowNodeEntry(
    graph,
    COUCHY_NODE_TAGS.LORAS,
    (n) =>
      String(n.class_type || '').toLowerCase().includes('power lora loader') ||
      Boolean(n.inputs?.PowerLoraLoaderHeaderWidget)
  );
  const node = entry?.[1];
  if (!node?.inputs) return null;
  const isPowerLoader =
    String(node.class_type || '').toLowerCase().includes('power lora loader') ||
    Boolean(node.inputs.PowerLoraLoaderHeaderWidget) ||
    Object.keys(node.inputs).some((k) => /^lora_\d+$/i.test(k));
  return isPowerLoader ? node : null;
}

/**
 * Computes pixel width & height (multiples of 64) from an aspect ratio string and megapixels (0.1 - 10.0).
 */
export function computeDimensionsFromMegapixels(
  aspectRatio: string,
  megapixels: number
): { width: number; height: number } {
  const mp = Math.max(0.1, Math.min(10.0, Number(megapixels) || 1.0));
  const totalPixels = mp * 1_000_000;

  let ratioW = 1;
  let ratioH = 1;
  const match = String(aspectRatio).match(/(\d+(?:\.\d+)?)\s*[:\/x]\s*(\d+(?:\.\d+)?)/i);
  if (match) {
    ratioW = Math.max(0.1, parseFloat(match[1]));
    ratioH = Math.max(0.1, parseFloat(match[2]));
  }

  const rawWidth = Math.sqrt(totalPixels * (ratioW / ratioH));
  const rawHeight = Math.sqrt(totalPixels * (ratioH / ratioW));

  const width = Math.max(64, Math.round(rawWidth / 64) * 64);
  const height = Math.max(64, Math.round(rawHeight / 64) * 64);
  return { width, height };
}

/**
 * Resolves the executable API workflow JSON object for a workflow row.
 * Built-in studio workflows always load fresh from their disk JSON file and overlay
 * saved user preferences from `app_settings`. Historical/gallery workflows read SQLite.
 */
export function getExecutableApiGraph(workflowRow: any): Record<string, any> | null {
  if (!workflowRow) return null;

  let workflowHash: string | null =
    typeof workflowRow.workflow_hash === 'string' ? workflowRow.workflow_hash : null;

  // Allow callers that selected only (id, api_workflow_json) to still resolve built-in hashes
  if (!workflowHash && Number.isFinite(Number(workflowRow.id))) {
    try {
      const row = db
        .prepare('SELECT workflow_hash FROM workflows WHERE id = ?')
        .get(Number(workflowRow.id)) as { workflow_hash?: string | null } | undefined;
      workflowHash = row?.workflow_hash ?? null;
    } catch {
      // ignore lookup failures on detached/mock rows
    }
  }

  const builtInDef = getBuiltInWorkflowByHash(workflowHash);
  if (builtInDef) {
    const diskGraph = loadBuiltInWorkflowDiskGraph(builtInDef);
    if (diskGraph) {
      const prefs = getBuiltInWorkflowPreferences(builtInDef.workflowHash);
      return applyPreferencesToGraph(diskGraph, prefs);
    }
  }

  if (workflowRow.api_workflow_json) {
    try {
      const parsed = JSON.parse(workflowRow.api_workflow_json);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed.nodes)) {
        return parsed;
      }
    } catch {
      // ignore invalid DB JSON and try visual fallback
    }
  }

  if (workflowRow.visual_workflow_json) {
    try {
      const parsed = JSON.parse(workflowRow.visual_workflow_json);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed.nodes)) {
        return parsed;
      }
    } catch {
      // ignore
    }
  }

  return null;
}

/**
 * Extracts default checkpoint/UNET, megapixel count, aspect ratio, and steps
 * from a workflow using `COUCHY:*` node tags (with safe class_type fallbacks).
 */
export function getWorkflowDefaults(workflowId: number): {
  defaultCheckpoint: string | null;
  defaultMegapixels: number | null;
  defaultAspectRatio: string | null;
  defaultSteps: number | null;
} {
  const wfRow = db.prepare('SELECT * FROM workflows WHERE id = ?').get(workflowId) as any;
  const apiGraph = getExecutableApiGraph(wfRow);
  if (!apiGraph) {
    return {
      defaultCheckpoint: null,
      defaultMegapixels: null,
      defaultAspectRatio: null,
      defaultSteps: null,
    };
  }

  let defaultCheckpoint: string | null = null;
  const ckptNode = findModelNode(apiGraph);
  if (ckptNode?.inputs) {
    const rawCkpt = ckptNode.inputs.unet_name ?? ckptNode.inputs.ckpt_name;
    if (typeof rawCkpt === 'string' && rawCkpt.trim()) {
      defaultCheckpoint = rawCkpt.trim();
    }
  }

  let defaultMegapixels: number | null = null;
  let defaultAspectRatio: string | null = null;
  const resNode = findResolutionNode(apiGraph);
  if (resNode?.inputs) {
    const rawMp = Number(resNode.inputs.megapixels);
    if (Number.isFinite(rawMp) && rawMp > 0) {
      defaultMegapixels = rawMp;
    }
    if (typeof resNode.inputs.aspect_ratio === 'string' && resNode.inputs.aspect_ratio.trim()) {
      defaultAspectRatio = normalizeResolutionSelectorRatio(resNode.inputs.aspect_ratio.trim());
    }
  }

  let defaultSteps: number | null = null;
  const stepsNode = findNodeEntryByTag(apiGraph, COUCHY_NODE_TAGS.STEPS)?.[1];
  const samplerNode = findSamplerNode(apiGraph);
  const rawSteps = Number(stepsNode?.inputs?.steps ?? stepsNode?.inputs?.value ?? samplerNode?.inputs?.steps);
  if (Number.isFinite(rawSteps) && rawSteps > 0) {
    defaultSteps = Math.round(rawSteps);
  }

  return { defaultCheckpoint, defaultMegapixels, defaultAspectRatio, defaultSteps };
}

/**
 * Detects an inline conditional upscale branch via `COUCHY:UPSCALE_SWITCH` / `COUCHY:UPSCALE_SCALE`
 * tags first, falling back to structural switch -> ImageScaleToTotalPixels <- ImageUpscaleWithModel wiring.
 */
export function findInlineUpscaleNodes(
  apiGraph: Record<string, any>
): { switchNodeId: string; scaleNodeId: string } | null {
  const taggedSwitch = findNodeEntryByTag(apiGraph, COUCHY_NODE_TAGS.UPSCALE_SWITCH);
  const taggedScale = findNodeEntryByTag(apiGraph, COUCHY_NODE_TAGS.UPSCALE_SCALE);
  if (taggedSwitch?.[1]?.inputs && taggedScale?.[1]?.inputs) {
    return { switchNodeId: taggedSwitch[0], scaleNodeId: taggedScale[0] };
  }

  for (const [nodeId, node] of Object.entries(apiGraph)) {
    if (!node || typeof node !== 'object' || node.class_type !== 'ComfySwitchNode') continue;
    const onTrue = node.inputs?.on_true;
    if (!Array.isArray(onTrue) || onTrue.length < 1) continue;
    const scaleId = String(onTrue[0]);
    const scaleNode = apiGraph[scaleId];
    if (scaleNode?.class_type !== 'ImageScaleToTotalPixels') continue;
    const upstreamImg = scaleNode.inputs?.image;
    if (
      Array.isArray(upstreamImg) &&
      apiGraph[String(upstreamImg[0])]?.class_type === 'ImageUpscaleWithModel'
    ) {
      return { switchNodeId: nodeId, scaleNodeId: scaleId };
    }
  }
  return null;
}

/**
 * Injects an edited positive prompt into a workflow graph
 * (`COUCHY:PROMPT` tag first, then originalPrompt match, then first positive CLIPTextEncode).
 */
export function injectPositivePromptIntoGraph(
  graph: Record<string, any>,
  nextPrompt: string,
  originalPrompt?: string | null
): boolean {
  const cleanNext = nextPrompt.trim();

  // 1. Canonical COUCHY:PROMPT hook node
  const taggedPrompt = findNodeEntryByTag(graph, COUCHY_NODE_TAGS.PROMPT);
  if (
    taggedPrompt?.[1]?.inputs &&
    writeFirstStringField(
      taggedPrompt[1].inputs,
      ['value', 'text', 'text_g', 'prompt', 'string'],
      cleanNext
    )
  ) {
    return true;
  }

  // 2. Match any node currently holding the extracted original positive prompt
  const origTrimmed = (originalPrompt || '').trim();
  if (origTrimmed) {
    for (const node of Object.values(graph)) {
      if (!node || typeof node !== 'object' || !node.inputs) continue;
      for (const field of ['value', 'text', 'text_g', 'text_l', 'prompt', 'positive', 'string']) {
        if (typeof node.inputs[field] === 'string' && node.inputs[field].trim() === origTrimmed) {
          node.inputs[field] = cleanNext;
          return true;
        }
      }
    }
  }

  // 3. Fallback to first positive CLIPTextEncode node
  for (const node of Object.values(graph)) {
    if (!node || typeof node !== 'object' || !node.inputs) continue;
    const classType = String(node.class_type || '');
    const title = String(node._meta?.title || '').toLowerCase();
    if (classType.includes('CLIPTextEncode') && !title.includes('negative')) {
      if (writeFirstStringField(node.inputs, ['text', 'text_g'], cleanNext)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Injects a negative prompt only when the workflow declares a `COUCHY:NEGATIVE_PROMPT` hook node.
 */
export function injectNegativePromptIntoGraph(
  graph: Record<string, any>,
  negativePrompt: string | null | undefined
): boolean {
  if (typeof negativePrompt !== 'string') return false;
  const taggedNeg = findNodeEntryByTag(graph, COUCHY_NODE_TAGS.NEGATIVE_PROMPT);
  if (!taggedNeg?.[1]?.inputs) return false;
  return writeFirstStringField(
    taggedNeg[1].inputs,
    ['text', 'text_g', 'value', 'prompt', 'string'],
    negativePrompt.trim()
  );
}

/**
 * Injects an edited list of LoRAs (filenames and strengths) into a workflow graph,
 * supporting both Power Lora Loader (rgthree) and standard LoraLoader / LoraLoaderModelOnly nodes.
 */
export function injectLorasIntoGraph(
  graph: Record<string, any>,
  loras: Array<{ loraName: string; modelStrength: number; clipStrength?: number }>,
  options?: { updateTriggerNode?: boolean }
): boolean {
  const activeLoras = (loras || []).filter((l) => Boolean(l.loraName?.trim()));
  let modified = false;

  const loraRowLookup = db.prepare(
    `SELECT comfyui_path, filename, trigger_word FROM models
     WHERE LOWER(filename) = LOWER(?) OR LOWER(comfyui_path) = LOWER(?)
     LIMIT 1`
  );

  const normalizeStem = (name: string): string =>
    name
      .trim()
      .replace(/\\/g, '/')
      .split('/')
      .pop()!
      .replace(/\.(safetensors|pt|ckpt|pth|bin|gguf|sft)$/i, '')
      .toLowerCase();

  const resolvedLoras: Array<{
    comfyPath: string;
    stem: string;
    modelStrength: number;
    clipStrength: number;
    triggerWord: string;
  }> = [];
  const seenStems = new Set<string>();

  for (const lora of activeLoras) {
    const stem = normalizeStem(lora.loraName);
    if (!stem || seenStems.has(stem)) continue;
    seenStems.add(stem);

    const row = loraRowLookup.get(lora.loraName, lora.loraName) as
      | { comfyui_path: string | null; filename: string | null; trigger_word: string | null }
      | undefined;

    const modelStrength = Number.isFinite(Number(lora.modelStrength))
      ? Number(lora.modelStrength)
      : 1.0;
    const clipStrength = Number.isFinite(Number(lora.clipStrength))
      ? Number(lora.clipStrength)
      : modelStrength;

    resolvedLoras.push({
      comfyPath: row?.comfyui_path || row?.filename || lora.loraName,
      stem,
      modelStrength,
      clipStrength,
      triggerWord: (row?.trigger_word || '').trim(),
    });
  }

  // 1. Update Power Lora Loader (rgthree) node if present
  const powerLoraNode = findPowerLoraNode(graph);
  if (powerLoraNode?.inputs) {
    const powerInputs = powerLoraNode.inputs;
    for (const key of Object.keys(powerInputs)) {
      if (/^lora_\d+$/i.test(key)) {
        delete powerInputs[key];
      }
    }

    resolvedLoras.forEach((entry, idx) => {
      powerInputs[`lora_${idx + 1}`] = {
        on: true,
        lora: entry.comfyPath,
        strength: entry.modelStrength,
      };
    });

    const enableLoraEntry = findNodeEntryByTag(graph, COUCHY_NODE_TAGS.ENABLE_LORA);
    if (enableLoraEntry?.[1]?.inputs && 'value' in enableLoraEntry[1].inputs) {
      enableLoraEntry[1].inputs.value = resolvedLoras.length > 0;
    }

    if (options?.updateTriggerNode !== false) {
      const triggerEntry = findNodeEntryByTag(graph, COUCHY_NODE_TAGS.TRIGGER);
      if (triggerEntry?.[1]?.inputs) {
        const triggers = resolvedLoras.map((l) => l.triggerWord).filter(Boolean);
        if (triggers.length > 0 || resolvedLoras.length === 0) {
          writeFirstStringField(
            triggerEntry[1].inputs,
            ['string_b', 'text', 'value', 'string'],
            triggers.join(', ')
          );
        }
      }
    }

    modified = true;
  }

  // 2. Update standard LoraLoader / LoraLoaderModelOnly nodes if present
  const taggedLoraEntry = findNodeEntryByTag(graph, COUCHY_NODE_TAGS.LORAS);
  const standardLoraNodes = Object.values(graph).filter(
    (n: any) =>
      n &&
      typeof n === 'object' &&
      n.inputs &&
      (n.class_type === 'LoraLoader' || n.class_type === 'LoraLoaderModelOnly')
  ) as Record<string, any>[];

  for (const node of standardLoraNodes) {
    const nodeLoraName = String(node.inputs.lora_name || '');
    const nodeStem = normalizeStem(nodeLoraName);
    const match =
      resolvedLoras.find((l) => l.stem === nodeStem) ||
      (taggedLoraEntry?.[1] === node ? resolvedLoras[0] : undefined);
    if (match) {
      node.inputs.lora_name = match.comfyPath;
      if ('strength_model' in node.inputs) node.inputs.strength_model = match.modelStrength;
      if ('strength_clip' in node.inputs) node.inputs.strength_clip = match.clipStrength;
    } else {
      if ('strength_model' in node.inputs) node.inputs.strength_model = 0;
      if ('strength_clip' in node.inputs) node.inputs.strength_clip = 0;
    }
    modified = true;
  }

  return modified;
}

export interface EditableGenerationParams {
  checkpointName?: string | null;
  vaeName?: string | null;
  seed?: string | number | null;
  steps?: number | null;
  cfg?: number | null;
  sampler?: string | null;
  scheduler?: string | null;
  denoise?: number | null;
  batchSize?: number | null;
  aspectRatio?: string | null;
}

/** Writes seed/steps across either split COUCHY:SEED/COUCHY:STEPS nodes or a unified sampler node. */
function applySeedAndStepsToGraph(
  graph: Record<string, any>,
  seed: number | null,
  steps: number | null
): boolean {
  let modified = false;
  let wroteSeed = false;
  let wroteSteps = false;

  if (seed !== null) {
    const seedEntry = findNodeEntryByTag(graph, COUCHY_NODE_TAGS.SEED);
    if (seedEntry?.[1]?.inputs) {
      const inputs = seedEntry[1].inputs;
      const field =
        'noise_seed' in inputs ? 'noise_seed' : 'seed' in inputs ? 'seed' : 'value';
      if (field in inputs) {
        inputs[field] = seed;
        wroteSeed = true;
        modified = true;
      }
    }
  }

  if (steps !== null) {
    const stepsEntry = findNodeEntryByTag(graph, COUCHY_NODE_TAGS.STEPS);
    if (stepsEntry?.[1]?.inputs) {
      const inputs = stepsEntry[1].inputs;
      const field = 'steps' in inputs ? 'steps' : 'value';
      if (field in inputs) {
        inputs[field] = steps;
        wroteSteps = true;
        modified = true;
      }
    }
  }

  const samplerNode = findSamplerNode(graph);
  if (samplerNode?.inputs) {
    const sInputs = samplerNode.inputs;
    if (seed !== null && !wroteSeed) {
      if ('noise_seed' in sInputs) {
        sInputs.noise_seed = seed;
        modified = true;
      } else if ('seed' in sInputs) {
        sInputs.seed = seed;
        modified = true;
      }
    }
    if (steps !== null && !wroteSteps && 'steps' in sInputs) {
      sInputs.steps = steps;
      modified = true;
    }
  }

  return modified;
}

/**
 * Injects edited generation parameters (Checkpoint, VAE, Seed, Steps, CFG,
 * Sampler, Scheduler, Denoise, Batch Size, Aspect Ratio) into a workflow graph.
 */
export function injectGenerationParamsIntoGraph(
  graph: Record<string, any>,
  params: EditableGenerationParams
): boolean {
  let modified = false;

  const modelPathLookup = db.prepare(
    `SELECT comfyui_path, filename FROM models
     WHERE LOWER(filename) = LOWER(?) OR LOWER(comfyui_path) = LOWER(?)
     LIMIT 1`
  );

  // 1. Checkpoint / UNET
  if (typeof params.checkpointName === 'string' && params.checkpointName.trim()) {
    const rawCkpt = params.checkpointName.trim();
    const row = modelPathLookup.get(rawCkpt, rawCkpt) as
      | { comfyui_path: string | null; filename: string | null }
      | undefined;
    const resolvedCkpt = row?.comfyui_path || row?.filename || rawCkpt;

    const ckptNode = findModelNode(graph);
    if (ckptNode?.inputs) {
      const ckptField = 'unet_name' in ckptNode.inputs ? 'unet_name' : 'ckpt_name';
      ckptNode.inputs[ckptField] = resolvedCkpt;
      modified = true;
    }
  }

  // 2. VAE
  if (typeof params.vaeName === 'string' && params.vaeName.trim()) {
    const rawVae = params.vaeName.trim();
    if (rawVae.toLowerCase() !== 'baked / default') {
      const row = modelPathLookup.get(rawVae, rawVae) as
        | { comfyui_path: string | null; filename: string | null }
        | undefined;
      const resolvedVae = row?.comfyui_path || row?.filename || rawVae;

      const vaeNode = findVaeNode(graph);
      if (vaeNode?.inputs && 'vae_name' in vaeNode.inputs) {
        vaeNode.inputs.vae_name = resolvedVae;
        modified = true;
      }
    }
  }

  // 3. Seed & Steps (supports split COUCHY:SEED / COUCHY:STEPS or unified KSampler)
  let parsedSeed: number | null = null;
  if (params.seed !== undefined && params.seed !== null && String(params.seed).trim() !== '') {
    const candidate = Number(String(params.seed).trim());
    if (Number.isFinite(candidate) && candidate >= 0) parsedSeed = Math.floor(candidate);
  }
  let parsedSteps: number | null = null;
  if (params.steps !== undefined && params.steps !== null) {
    const candidate = Number(params.steps);
    if (Number.isFinite(candidate) && candidate > 0) {
      parsedSteps = Math.max(1, Math.min(200, Math.round(candidate)));
    }
  }
  if (applySeedAndStepsToGraph(graph, parsedSeed, parsedSteps)) {
    modified = true;
  }

  // 4. Remaining sampler settings (CFG, Sampler, Scheduler, Denoise)
  const samplerNode = findSamplerNode(graph);
  if (samplerNode?.inputs) {
    const sInputs = samplerNode.inputs;

    if (params.cfg !== undefined && params.cfg !== null) {
      const parsedCfg = Number(params.cfg);
      if (Number.isFinite(parsedCfg) && parsedCfg >= 0) {
        sInputs.cfg = Number(parsedCfg.toFixed(2));
        modified = true;
      }
    }

    if (typeof params.sampler === 'string' && params.sampler.trim()) {
      if ('sampler_name' in sInputs) {
        sInputs.sampler_name = params.sampler.trim();
        modified = true;
      } else if ('sampler' in sInputs) {
        sInputs.sampler = params.sampler.trim();
        modified = true;
      }
    }

    if (typeof params.scheduler === 'string' && params.scheduler.trim()) {
      if ('scheduler' in sInputs) {
        sInputs.scheduler = params.scheduler.trim();
        modified = true;
      }
    }

    if (params.denoise !== undefined && params.denoise !== null) {
      const parsedDenoise = Number(params.denoise);
      if (Number.isFinite(parsedDenoise) && parsedDenoise >= 0) {
        sInputs.denoise = Math.max(0, Math.min(1, Number(parsedDenoise.toFixed(3))));
        modified = true;
      }
    }
  }

  // 5. Batch Size
  if (params.batchSize !== undefined && params.batchSize !== null) {
    const parsedBatch = Number(params.batchSize);
    if (Number.isFinite(parsedBatch) && parsedBatch >= 1) {
      const clampedBatch = Math.max(1, Math.min(16, Math.round(parsedBatch)));
      for (const node of Object.values(graph)) {
        if (!node || typeof node !== 'object' || !node.inputs) continue;
        if ('batch_size' in node.inputs) {
          node.inputs.batch_size = clampedBatch;
          modified = true;
        }
      }
    }
  }

  // 6. Aspect Ratio
  if (typeof params.aspectRatio === 'string' && params.aspectRatio.trim()) {
    const normalizedRatio = normalizeResolutionSelectorRatio(params.aspectRatio.trim());
    const resNode = findResolutionNode(graph);
    if (resNode?.inputs) {
      if ('aspect_ratio' in resNode.inputs) {
        resNode.inputs.aspect_ratio = normalizedRatio;
        modified = true;
      } else if (
        typeof resNode.inputs.width === 'number' &&
        typeof resNode.inputs.height === 'number'
      ) {
        const currentMp = Math.max(
          0.25,
          Math.min(10.0, (resNode.inputs.width * resNode.inputs.height) / 1_000_000)
        );
        const dims = computeDimensionsFromMegapixels(normalizedRatio, currentMp);
        resNode.inputs.width = dims.width;
        resNode.inputs.height = dims.height;
        modified = true;
      }
    }
  }

  return modified;
}

/**
 * Tag-driven compiler for built-in studio workflows (`COUCHY:*` node hooks).
 * Supports Krea 2 (UNETLoader, ResolutionSelector, inline ESRGAN upscale, Power Lora Loader)
 * as well as future model families (CheckpointLoaderSimple, COUCHY:NEGATIVE_PROMPT, split SEED/STEPS).
 */
export function compileWorkflowForGeneration(params: {
  workflowId: number;
  positivePrompt: string;
  triggerWord?: string;
  negativePrompt: string;
  seed: string | number;
  aspectRatio: string;
  megapixels: number;
  steps?: number;
  width: number;
  height: number;
  loras: GenerationLoraSelection[];
  checkpointName?: string;
}): Record<string, any> {
  const wfRow = db.prepare('SELECT * FROM workflows WHERE id = ?').get(params.workflowId) as any;
  const baseGraph = getExecutableApiGraph(wfRow);
  if (!baseGraph) {
    throw new Error('Selected workflow does not contain a valid ComfyUI API node graph.');
  }

  const builtInDef = getBuiltInWorkflowByHash(wfRow?.workflow_hash);
  const graph: Record<string, any> = JSON.parse(JSON.stringify(baseGraph));

  // 1. Positive Prompt (COUCHY:PROMPT) & optional Negative Prompt (COUCHY:NEGATIVE_PROMPT)
  const cleanPositivePrompt = (params.positivePrompt || '')
    .replace(/\b[\w\.\-]+\.(?:safetensors|ckpt|pt|bin)\b/gi, '')
    .replace(/\s*,\s*,+/g, ',')
    .replace(/^[\s,;:\-–—]+/, '')
    .replace(/[\s,;:\-–—]+$/, '')
    .trim();
  injectPositivePromptIntoGraph(graph, cleanPositivePrompt || params.positivePrompt);
  injectNegativePromptIntoGraph(graph, params.negativePrompt);

  // 2. Character / LoRA Trigger Word (COUCHY:TRIGGER) — deduplicate inline prompt tokens
  const activeLoras = (params.loras || []).filter((l) => Boolean(l.loraName?.trim()));
  const rawTriggerWord =
    params.triggerWord !== undefined
      ? String(params.triggerWord).trim()
      : activeLoras
          .map((l) => (l.triggerWord || '').trim())
          .filter(Boolean)
          .join(', ');
  const promptForTriggerCheck = cleanPositivePrompt || params.positivePrompt || '';
  const resolvedTriggerWord = rawTriggerWord
    .split(',')
    .map((t) => t.trim())
    .filter((token) => {
      if (!token) return false;
      const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const inlineMatch = new RegExp(`(?:^|[^\\w])${escaped}(?:$|[^\\w])`, 'i');
      return !inlineMatch.test(promptForTriggerCheck);
    })
    .join(', ');

  const triggerEntry = findNodeEntryByTag(graph, COUCHY_NODE_TAGS.TRIGGER);
  if (triggerEntry?.[1]?.inputs) {
    writeFirstStringField(
      triggerEntry[1].inputs,
      ['string_b', 'text', 'value', 'string'],
      resolvedTriggerWord
    );
  }

  // 3. Seed & Steps (COUCHY:SAMPLER / optional split COUCHY:SEED + COUCHY:STEPS)
  const numericSeed =
    Number(params.seed) > 0
      ? Math.floor(Number(params.seed))
      : Math.floor(Math.random() * 1e15) + 1;
  let requestedSteps: number | null = null;
  if (params.steps !== undefined && params.steps !== null) {
    const parsedSteps = Number(params.steps);
    if (Number.isFinite(parsedSteps) && parsedSteps > 0) {
      requestedSteps = Math.max(1, Math.min(100, Math.round(parsedSteps)));
    }
  }
  applySeedAndStepsToGraph(graph, numericSeed, requestedSteps);

  // 4. Resolution (COUCHY:RESOLUTION) & optional inline upscale (COUCHY:UPSCALE_SWITCH / UPSCALE_SCALE)
  const requestedMp = Math.max(0.5, Math.min(10.0, Number(params.megapixels) || 3.0));
  const inlineUpscale = findInlineUpscaleNodes(graph);
  const baseMpCap = builtInDef?.capabilities.baseMpCap ?? 3.0;
  const shouldUpscale = Boolean(inlineUpscale) && requestedMp > baseMpCap;
  const baseMp = inlineUpscale ? Math.min(baseMpCap, requestedMp) : requestedMp;
  const baseDims = shouldUpscale
    ? computeDimensionsFromMegapixels(params.aspectRatio, baseMp)
    : { width: params.width, height: params.height };

  const resNode = findResolutionNode(graph);
  if (resNode?.inputs) {
    const resInputs = resNode.inputs;
    if ('aspect_ratio' in resInputs || 'megapixels' in resInputs) {
      resInputs.aspect_ratio = normalizeResolutionSelectorRatio(params.aspectRatio);
      resInputs.megapixels = Number(baseMp.toFixed(2));
    }
    if (typeof resInputs.width === 'number') resInputs.width = baseDims.width;
    if (typeof resInputs.height === 'number') resInputs.height = baseDims.height;
    if (typeof resInputs.batch_size === 'number') resInputs.batch_size = 1;
  }

  if (inlineUpscale) {
    graph[inlineUpscale.switchNodeId].inputs.switch = shouldUpscale;
    if (shouldUpscale) {
      graph[inlineUpscale.scaleNodeId].inputs.megapixels = Number(requestedMp.toFixed(2));
    }
  }

  // 5. Diffusion Model Override (COUCHY:MODEL — supports UNETLoader or CheckpointLoaderSimple)
  if (params.checkpointName) {
    const ckptModelRow = db
      .prepare(
        `SELECT comfyui_path FROM models
         WHERE LOWER(filename) = LOWER(?) OR LOWER(comfyui_path) = LOWER(?)
         LIMIT 1`
      )
      .get(params.checkpointName, params.checkpointName) as { comfyui_path: string | null } | undefined;
    const resolvedCkptName = ckptModelRow?.comfyui_path || params.checkpointName;

    const ckptNode = findModelNode(graph);
    if (ckptNode?.inputs) {
      const ckptField = 'unet_name' in ckptNode.inputs ? 'unet_name' : 'ckpt_name';
      ckptNode.inputs[ckptField] = resolvedCkptName;
    }
  }

  // 6. LoRA Stack (COUCHY:LORAS + optional COUCHY:ENABLE_LORA)
  // Trigger node was already populated with inline-deduplicated tokens above.
  injectLorasIntoGraph(graph, activeLoras, { updateTriggerNode: false });

  return graph;
}

/**
 * Loads the internal upscale workflow template (`src/server/workflows/upscale_workflow.json`),
 * injects the source image and target megapixel count, and upgrades any terminal
 * `PreviewImage` node to `SaveImage` for gallery indexing.
 */
export function compileUpscaleWorkflow(params: {
  imageFilename: string;
  subfolder?: string;
  sourceType?: 'input' | 'output';
  targetMegapixels: number;
  filenamePrefix?: string;
}): Record<string, any> {
  const rawJson = fs.readFileSync(UPSCALE_WORKFLOW_PATH, 'utf-8');
  const graph = JSON.parse(rawJson) as Record<string, any>;

  const cleanSubfolder = (params.subfolder || '').trim().replace(/^\/+|\/+$/g, '');
  const sourceSuffix = params.sourceType === 'input' ? '[input]' : '[output]';
  const annotatedImage = cleanSubfolder
    ? `${cleanSubfolder}/${params.imageFilename} ${sourceSuffix}`
    : `${params.imageFilename} ${sourceSuffix}`;
  const targetMp = Math.max(0.5, Math.min(10.0, Number(params.targetMegapixels) || 5.0));

  const upscaleModelNodeIds = new Set<string>();
  const scaleNodeIds: string[] = [];
  for (const [nodeId, node] of Object.entries(graph)) {
    if (!node || typeof node !== 'object') continue;
    const classType = String(node.class_type || '');
    if (classType === 'ImageUpscaleWithModel') {
      upscaleModelNodeIds.add(nodeId);
    } else if (classType === 'ImageScaleToTotalPixels') {
      scaleNodeIds.push(nodeId);
    }
  }

  const targetScaleNodeId =
    scaleNodeIds.find((id) => {
      const imgInput = graph[id]?.inputs?.image;
      return Array.isArray(imgInput) && upscaleModelNodeIds.has(String(imgInput[0]));
    }) ||
    scaleNodeIds.find((id) => Number(graph[id]?.inputs?.megapixels) !== 3) ||
    scaleNodeIds[scaleNodeIds.length - 1] ||
    null;

  for (const [nodeId, node] of Object.entries(graph)) {
    if (!node || typeof node !== 'object') continue;
    const classType = String(node.class_type || '');
    const inputs = node.inputs && typeof node.inputs === 'object' ? node.inputs : {};

    if (classType === 'LoadImage') {
      inputs.image = annotatedImage;
    } else if (
      nodeId === targetScaleNodeId ||
      (!targetScaleNodeId && classType !== 'ImageScaleToTotalPixels' && 'megapixels' in inputs)
    ) {
      inputs.megapixels = Number(targetMp.toFixed(2));
    } else if (classType === 'PreviewImage' || classType === 'SaveImage') {
      node.class_type = 'SaveImage';
      inputs.filename_prefix =
        params.filenamePrefix || inputs.filename_prefix || 'Krea2_turbo_upscaled';
      if (node._meta && typeof node._meta === 'object') {
        node._meta.title = 'Save Image';
      }
    }
  }

  return graph;
}
