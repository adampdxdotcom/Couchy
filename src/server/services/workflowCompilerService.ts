import fs from 'fs';
import { db } from '../db.ts';
import {
  COUCHY_NODE_TAGS,
  findNodeEntryByTag,
  getBuiltInWorkflowByHash,
} from '../workflows/builtInWorkflowRegistry.ts';
import { resolveServerWorkflowPath } from '../workflows/workflowPaths.ts';
import {
  normalizeResolutionSelectorRatio,
  type GenerationLoraSelection,
} from '../../shared/types.ts';
import {
  computeDimensionsFromMegapixels,
  findInlineUpscaleNodes,
  findModelNode,
  findResolutionNode,
  getExecutableApiGraph,
  getWorkflowDefaults,
  lookupLocalModelComfyMeta,
  writeFirstStringField,
} from './workflowGraphDiscovery.ts';
import {
  applySeedAndStepsToGraph,
  injectGenerationParamsIntoGraph,
  injectLorasIntoGraph,
  injectNegativePromptIntoGraph,
  injectPositivePromptIntoGraph,
  type EditableGenerationParams,
} from './workflowGraphInjection.ts';

export {
  computeDimensionsFromMegapixels,
  findInlineUpscaleNodes,
  getExecutableApiGraph,
  getWorkflowDefaults,
  injectGenerationParamsIntoGraph,
  injectLorasIntoGraph,
  injectNegativePromptIntoGraph,
  injectPositivePromptIntoGraph,
  type EditableGenerationParams,
};

const UPSCALE_WORKFLOW_PATH = resolveServerWorkflowPath('upscale_workflow.json');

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
    const ckptModelRow = lookupLocalModelComfyMeta(params.checkpointName);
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
