import { COUCHY_NODE_TAGS, findNodeEntryByTag } from '../workflows/builtInWorkflowRegistry.ts';
import { normalizeResolutionSelectorRatio } from '../../shared/types.ts';
import {
  computeDimensionsFromMegapixels,
  findModelNode,
  findPowerLoraNode,
  findResolutionNode,
  findSamplerNode,
  findVaeNode,
  lookupLocalModelComfyMeta,
  writeFirstStringField,
} from './workflowGraphDiscovery.ts';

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

    const row = lookupLocalModelComfyMeta(lora.loraName);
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

/** Writes seed/steps across either split COUCHY:SEED/COUCHY:STEPS nodes or a unified sampler node. */
export function applySeedAndStepsToGraph(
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

  // 1. Checkpoint / UNET
  if (typeof params.checkpointName === 'string' && params.checkpointName.trim()) {
    const rawCkpt = params.checkpointName.trim();
    const row = lookupLocalModelComfyMeta(rawCkpt);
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
      const row = lookupLocalModelComfyMeta(rawVae);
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
