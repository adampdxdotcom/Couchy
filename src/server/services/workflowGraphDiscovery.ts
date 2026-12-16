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
import { normalizeResolutionSelectorRatio } from '../../shared/types.ts';

/** Writes a string into the first matching text-like field on a node's inputs. */
export function writeFirstStringField(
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

/** Resolves a model's ComfyUI-relative path (and optional trigger word) from SQLite. */
export function lookupLocalModelComfyMeta(
  rawName: string
): { comfyui_path: string | null; filename: string | null; trigger_word: string | null } | undefined {
  return db
    .prepare(
      `SELECT comfyui_path, filename, trigger_word FROM models
       WHERE LOWER(filename) = LOWER(?) OR LOWER(comfyui_path) = LOWER(?)
       LIMIT 1`
    )
    .get(rawName, rawName) as
    | { comfyui_path: string | null; filename: string | null; trigger_word: string | null }
    | undefined;
}

/** Locates the diffusion model loader node (COUCHY:MODEL tag or UNET/Checkpoint fallback). */
export function findModelNode(graph: Record<string, any>): Record<string, any> | null {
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
export function findVaeNode(graph: Record<string, any>): Record<string, any> | null {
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
export function findSamplerNode(graph: Record<string, any>): Record<string, any> | null {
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
export function findResolutionNode(graph: Record<string, any>): Record<string, any> | null {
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
export function findPowerLoraNode(graph: Record<string, any>): Record<string, any> | null {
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
  const rawSteps = Number(
    stepsNode?.inputs?.steps ?? stepsNode?.inputs?.value ?? samplerNode?.inputs?.steps
  );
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
