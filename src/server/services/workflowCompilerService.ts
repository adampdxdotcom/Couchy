import fs from 'fs';
import path from 'path';
import { db } from '../db.ts';
import { resolveServerWorkflowPath } from '../workflows/workflowPaths.ts';
import {
  normalizeResolutionSelectorRatio,
  type GenerationLoraSelection,
} from '../../shared/types.ts';

const UPSCALE_WORKFLOW_PATH = resolveServerWorkflowPath('upscale_workflow.json');
const PRIMARY_WORKFLOW_PATH = resolveServerWorkflowPath('primary_workflow.json');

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
 * SQLite (`api_workflow_json`) is the primary source of truth so user edits persist;
 * `primary_workflow.json` is used only as a fallback when the DB graph is absent/invalid.
 */
export function getExecutableApiGraph(workflowRow: any): Record<string, any> | null {
  if (!workflowRow) return null;
  if (workflowRow.api_workflow_json) {
    try {
      const parsed = JSON.parse(workflowRow.api_workflow_json);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed.nodes)) {
        return parsed;
      }
    } catch {
      // ignore invalid DB JSON and try fallbacks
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
  if (
    workflowRow.workflow_hash === 'default-krea2-turbo-workflow' &&
    fs.existsSync(PRIMARY_WORKFLOW_PATH)
  ) {
    try {
      const parsed = JSON.parse(fs.readFileSync(PRIMARY_WORKFLOW_PATH, 'utf-8'));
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
 * Extracts default checkpoint, megapixel count, and aspect ratio directly from
 * known System Workflow nodes (#49 ResolutionSelector and #30_10 UNETLoader).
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
  const ckptNode =
    apiGraph['30_10'] ||
    Object.values(apiGraph).find(
      (n: any) =>
        n &&
        typeof n === 'object' &&
        (String(n.class_type || '').includes('UNETLoader') ||
          String(n.class_type || '').includes('CheckpointLoader'))
    );
  if (ckptNode?.inputs) {
    const rawCkpt = ckptNode.inputs.unet_name ?? ckptNode.inputs.ckpt_name;
    if (typeof rawCkpt === 'string' && rawCkpt.trim()) {
      defaultCheckpoint = rawCkpt.trim();
    }
  }

  let defaultMegapixels: number | null = null;
  let defaultAspectRatio: string | null = null;
  const resNode =
    apiGraph['49']?.class_type === 'ResolutionSelector'
      ? apiGraph['49']
      : Object.values(apiGraph).find(
          (n: any) => n && typeof n === 'object' && n.class_type === 'ResolutionSelector'
        );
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
  const samplerNode =
    apiGraph['30_3']?.inputs
      ? apiGraph['30_3']
      : Object.values(apiGraph).find(
          (n: any) => n && typeof n === 'object' && String(n.class_type || '').includes('KSampler')
        );
  if (samplerNode?.inputs) {
    const rawSteps = Number(samplerNode.inputs.steps);
    if (Number.isFinite(rawSteps) && rawSteps > 0) {
      defaultSteps = Math.round(rawSteps);
    }
  }

  return { defaultCheckpoint, defaultMegapixels, defaultAspectRatio, defaultSteps };
}

/**
 * Detects an inline conditional upscale branch inside a generation workflow
 * (primary_workflow.json Switch #51 -> ImageScaleToTotalPixels #52 <- ImageUpscaleWithModel #53).
 */
export function findInlineUpscaleNodes(
  apiGraph: Record<string, any>
): { switchNodeId: string; scaleNodeId: string } | null {
  if (
    apiGraph['51']?.class_type === 'ComfySwitchNode' &&
    apiGraph['52']?.class_type === 'ImageScaleToTotalPixels' &&
    Array.isArray(apiGraph['51']?.inputs?.on_true) &&
    String(apiGraph['51'].inputs.on_true[0]) === '52'
  ) {
    return { switchNodeId: '51', scaleNodeId: '52' };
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
 * Injects an edited positive prompt into a reproduced workflow graph
 * (checking primary System Workflow Node #30_19 first, then originalPrompt / CLIPTextEncode).
 */
export function injectPositivePromptIntoGraph(
  graph: Record<string, any>,
  nextPrompt: string,
  originalPrompt?: string | null
): boolean {
  const cleanNext = nextPrompt.trim();

  // 1. Primary System Workflow User Prompt node (#30_19)
  if (graph['30_19']?.inputs && typeof graph['30_19'].inputs.value === 'string') {
    graph['30_19'].inputs.value = cleanNext;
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
      const field = typeof node.inputs.text === 'string' ? 'text' : 'text_g';
      if (typeof node.inputs[field] === 'string') {
        node.inputs[field] = cleanNext;
        return true;
      }
    }
  }

  return false;
}

/**
 * Injects an edited list of LoRAs (filenames and strengths) into a reproduced workflow graph,
 * supporting both Power Lora Loader (rgthree) and standard LoraLoader / LoraLoaderModelOnly nodes.
 */
export function injectLorasIntoGraph(
  graph: Record<string, any>,
  loras: Array<{ loraName: string; modelStrength: number; clipStrength?: number }>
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
  const powerLoraNode =
    graph['50']?.inputs
      ? graph['50']
      : Object.values(graph).find(
          (n: any) =>
            n &&
            typeof n === 'object' &&
            (String(n.class_type || '').toLowerCase().includes('power lora loader') ||
              Boolean(n.inputs?.PowerLoraLoaderHeaderWidget))
        );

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

    if (graph['30_23']?.inputs && 'value' in graph['30_23'].inputs) {
      graph['30_23'].inputs.value = resolvedLoras.length > 0;
    }

    if (graph['30_27']?.inputs && 'string_b' in graph['30_27'].inputs) {
      const triggers = resolvedLoras.map((l) => l.triggerWord).filter(Boolean);
      if (triggers.length > 0 || resolvedLoras.length === 0) {
        graph['30_27'].inputs.string_b = triggers.join(', ');
      }
    }

    modified = true;
  }

  // 2. Update standard LoraLoader / LoraLoaderModelOnly nodes if present
  for (const node of Object.values(graph)) {
    if (!node || typeof node !== 'object' || !node.inputs) continue;
    const classType = String(node.class_type || '');
    if (classType === 'LoraLoader' || classType === 'LoraLoaderModelOnly') {
      const nodeLoraName = String(node.inputs.lora_name || '');
      const nodeStem = normalizeStem(nodeLoraName);
      const match = resolvedLoras.find((l) => l.stem === nodeStem);
      if (match) {
        node.inputs.lora_name = match.comfyPath;
        if ('strength_model' in node.inputs) {
          node.inputs.strength_model = match.modelStrength;
        }
        if ('strength_clip' in node.inputs) {
          node.inputs.strength_clip = match.clipStrength;
        }
      } else {
        // Disable removed LoRA in single-loader node by zeroing strengths
        if ('strength_model' in node.inputs) {
          node.inputs.strength_model = 0;
        }
        if ('strength_clip' in node.inputs) {
          node.inputs.strength_clip = 0;
        }
      }
      modified = true;
    }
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

/**
 * Injects edited generation parameters (Checkpoint, VAE, Seed, Steps, CFG,
 * Sampler, Scheduler, Denoise, Batch Size) into a reproduced workflow graph.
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

    const ckptNode =
      graph['30_10']?.inputs
        ? graph['30_10']
        : Object.values(graph).find(
            (n: any) =>
              n &&
              typeof n === 'object' &&
              (String(n.class_type || '').includes('UNETLoader') ||
                String(n.class_type || '').includes('CheckpointLoader'))
          );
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

      const vaeNode = Object.values(graph).find(
        (n: any) =>
          n &&
          typeof n === 'object' &&
          (String(n.class_type || '').includes('VAELoader') ||
            (n.inputs && 'vae_name' in n.inputs))
      ) as Record<string, any> | undefined;

      if (vaeNode?.inputs && 'vae_name' in vaeNode.inputs) {
        vaeNode.inputs.vae_name = resolvedVae;
        modified = true;
      }
    }
  }

  // 3. KSampler parameters (Seed, Steps, CFG, Sampler, Scheduler, Denoise)
  const samplerNode =
    graph['30_3']?.inputs
      ? graph['30_3']
      : Object.values(graph).find(
          (n: any) => n && typeof n === 'object' && String(n.class_type || '').includes('KSampler')
        );

  if (samplerNode?.inputs) {
    const sInputs = samplerNode.inputs;

    if (params.seed !== undefined && params.seed !== null && String(params.seed).trim() !== '') {
      const parsedSeed = Number(String(params.seed).trim());
      if (Number.isFinite(parsedSeed) && parsedSeed >= 0) {
        const seedField = 'noise_seed' in sInputs ? 'noise_seed' : 'seed';
        sInputs[seedField] = Math.floor(parsedSeed);
        modified = true;
      }
    }

    if (params.steps !== undefined && params.steps !== null) {
      const parsedSteps = Number(params.steps);
      if (Number.isFinite(parsedSteps) && parsedSteps > 0) {
        sInputs.steps = Math.max(1, Math.min(200, Math.round(parsedSteps)));
        modified = true;
      }
    }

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

  // 4. Batch Size (EmptyLatentImage or ResolutionSelector)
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

  // 5. Aspect Ratio (ResolutionSelector or EmptyLatentImage)
  if (typeof params.aspectRatio === 'string' && params.aspectRatio.trim()) {
    const normalizedRatio = normalizeResolutionSelectorRatio(params.aspectRatio.trim());
    const resNode =
      graph['49']?.class_type === 'ResolutionSelector'
        ? graph['49']
        : Object.values(graph).find(
            (n: any) =>
              n &&
              typeof n === 'object' &&
              n.inputs &&
              (n.class_type === 'ResolutionSelector' ||
                'aspect_ratio' in n.inputs ||
                /Empty.*Latent/i.test(String(n.class_type || '')))
          );

    if (resNode?.inputs) {
      if ('aspect_ratio' in resNode.inputs) {
        resNode.inputs.aspect_ratio = normalizedRatio;
        modified = true;
      } else if (
        typeof resNode.inputs.width === 'number' &&
        typeof resNode.inputs.height === 'number'
      ) {
        // Preserve existing megapixel area when recomputing latent width/height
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
 * Deterministic compiler for the primary Krea2_turbo System Workflow (`primary_workflow.json`):
 * - Node #30_19: User Prompt value
 * - Node #30_27: LoRA Trigger Word string_b
 * - Node #50 & #30_23: Power Lora Loader (rgthree) + Enable LoRA boolean
 * - Node #49: ResolutionSelector (base MP clamped <= 3.0)
 * - Node #51 & #52: Inline 4x-ESRGAN upscale switch + ImageScaleToTotalPixels (when target > 3.0 MP)
 * - Node #30_3: KSampler seed (64-bit safe integer)
 * - Node #30_10: UNETLoader unet_name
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

  const graph: Record<string, any> = JSON.parse(JSON.stringify(baseGraph));

  // 1. Positive Prompt (Node #30_19 or fallback CLIPTextEncode)
  const cleanPositivePrompt = (params.positivePrompt || '')
    .replace(/\b[\w\.\-]+\.(?:safetensors|ckpt|pt|bin)\b/gi, '')
    .replace(/\s*,\s*,+/g, ',')
    .replace(/^[\s,;:\-–—]+/, '')
    .replace(/[\s,;:\-–—]+$/, '')
    .trim();
  injectPositivePromptIntoGraph(graph, cleanPositivePrompt || params.positivePrompt);

  // 2. Character / LoRA Trigger Word (Node #30_27)
  // Omit any token already embedded inline in the positive prompt (e.g., dual-character binding)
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

  if (graph['30_27']?.inputs) {
    graph['30_27'].inputs.string_b = resolvedTriggerWord;
  }

  // 3. Seed (Node #30_3 KSampler or first KSampler)
  const numericSeed =
    Number(params.seed) > 0
      ? Math.floor(Number(params.seed))
      : Math.floor(Math.random() * 1e15) + 1;
  const samplerNode =
    graph['30_3']?.inputs
      ? graph['30_3']
      : Object.values(graph).find(
          (n: any) => n && typeof n === 'object' && String(n.class_type || '').includes('KSampler')
        );
  if (samplerNode?.inputs) {
    const seedField = typeof samplerNode.inputs.noise_seed === 'number' ? 'noise_seed' : 'seed';
    samplerNode.inputs[seedField] = numericSeed;
    if (params.steps !== undefined && params.steps !== null) {
      const requestedSteps = Number(params.steps);
      if (Number.isFinite(requestedSteps) && requestedSteps > 0) {
        samplerNode.inputs.steps = Math.max(1, Math.min(100, Math.round(requestedSteps)));
      }
    }
  }

  // 4. Resolution Selector (#49 capped at 3.0 MP) & Inline Upscale Switch (#51/#52 for > 3.0 MP)
  const requestedMp = Math.max(0.5, Math.min(10.0, Number(params.megapixels) || 3.0));
  const shouldUpscale = requestedMp > 3.0;
  const baseMp = Math.min(3.0, requestedMp);
  const baseDims = shouldUpscale
    ? computeDimensionsFromMegapixels(params.aspectRatio, baseMp)
    : { width: params.width, height: params.height };

  const resNode =
    graph['49']?.class_type === 'ResolutionSelector'
      ? graph['49']
      : Object.values(graph).find(
          (n: any) =>
            n &&
            typeof n === 'object' &&
            (n.class_type === 'ResolutionSelector' ||
              String(n.class_type || '').includes('EmptyLatent'))
        );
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

  const inlineUpscale = findInlineUpscaleNodes(graph);
  if (inlineUpscale) {
    graph[inlineUpscale.switchNodeId].inputs.switch = shouldUpscale;
    if (shouldUpscale) {
      graph[inlineUpscale.scaleNodeId].inputs.megapixels = Number(requestedMp.toFixed(2));
    }
  }

  // 5. Diffusion Model Override (Node #30_10 UNETLoader — prefer exact comfyui_path if nested)
  if (params.checkpointName) {
    const ckptModelRow = db
      .prepare(
        `SELECT comfyui_path FROM models
         WHERE LOWER(filename) = LOWER(?) OR LOWER(comfyui_path) = LOWER(?)
         LIMIT 1`
      )
      .get(params.checkpointName, params.checkpointName) as { comfyui_path: string | null } | undefined;
    const resolvedCkptName = ckptModelRow?.comfyui_path || params.checkpointName;

    const ckptNode =
      graph['30_10']?.inputs
        ? graph['30_10']
        : Object.values(graph).find(
            (n: any) =>
              n &&
              typeof n === 'object' &&
              (String(n.class_type || '').includes('UNETLoader') ||
                String(n.class_type || '').includes('CheckpointLoader'))
          );
    if (ckptNode?.inputs) {
      const ckptField = 'unet_name' in ckptNode.inputs ? 'unet_name' : 'ckpt_name';
      ckptNode.inputs[ckptField] = resolvedCkptName;
    }
  }

  // 6. Power Lora Loader (Node #50) & Enable LoRA Boolean (Node #30_23)
  const powerLoraNode =
    graph['50']?.inputs
      ? graph['50']
      : Object.values(graph).find(
          (n: any) =>
            n &&
            typeof n === 'object' &&
            (String(n.class_type || '').toLowerCase().includes('power lora loader') ||
              Boolean(n.inputs?.PowerLoraLoaderHeaderWidget))
        );

  if (powerLoraNode?.inputs) {
    const powerInputs = powerLoraNode.inputs;
    for (const key of Object.keys(powerInputs)) {
      if (/^lora_\d+$/i.test(key)) {
        delete powerInputs[key];
      }
    }

    const loraPathLookup = db.prepare(
      `SELECT comfyui_path FROM models
       WHERE LOWER(filename) = LOWER(?) OR LOWER(comfyui_path) = LOWER(?)
       LIMIT 1`
    );

    const combinedLoras: { on: boolean; lora: string; strength: number }[] = [];
    const seenLoraNames = new Set<string>();
    for (const lora of activeLoras) {
      const normalizedBasename = lora.loraName
        .trim()
        .replace(/\\/g, '/')
        .split('/')
        .pop()!
        .toLowerCase();
      if (!seenLoraNames.has(normalizedBasename)) {
        seenLoraNames.add(normalizedBasename);
        const loraRow = loraPathLookup.get(lora.loraName, lora.loraName) as
          | { comfyui_path: string | null }
          | undefined;
        combinedLoras.push({
          on: true,
          lora: loraRow?.comfyui_path || lora.loraName,
          strength: Number(lora.modelStrength ?? 1.0),
        });
      }
    }

    combinedLoras.forEach((entry, idx) => {
      powerInputs[`lora_${idx + 1}`] = {
        on: entry.on,
        lora: entry.lora,
        strength: entry.strength,
      };
    });

    if (graph['30_23']?.inputs && 'value' in graph['30_23'].inputs) {
      graph['30_23'].inputs.value = combinedLoras.length > 0;
    }
  }

  return graph;
}

/**
 * Loads the internal upscale workflow template (`src/server/workflows/upscale_workflow.json`),
 * injects the source image and target megapixel count into Node #9 (leaving Node #13's 3MP clamp intact),
 * and upgrades any terminal `PreviewImage` node to `SaveImage` for gallery indexing.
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
