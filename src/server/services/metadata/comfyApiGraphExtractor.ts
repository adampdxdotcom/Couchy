import {
  addLoraIfUnique,
  addModelIfUnique,
  cleanModelBasename,
  type ParsedImageMetadata,
} from './pngMetadataTypes.ts';

/**
 * Recursively resolves prompt text upstream through ComfyUI conditioning, switches,
 * previews, string concatenations, and primitive string nodes (e.g. Krea2_turbo #30_6 -> #30_19).
 */
function resolvePromptTextFromNode(
  graph: Record<string, any>,
  nodeId: string,
  visited = new Set<string>()
): string | null {
  if (!nodeId || visited.has(nodeId)) return null;
  visited.add(nodeId);

  const node = graph[nodeId];
  if (!node || typeof node !== 'object') return null;

  const classType = String(node.class_type || '');
  const title = String(node._meta?.title || '').toLowerCase();
  const inputs = node.inputs || {};

  // 1. Never extract text through ConditioningZeroOut (e.g. Node #30_13 negative zero-out)
  if (/ConditioningZeroOut/i.test(classType)) {
    return null;
  }

  // 2. Ignore LLM System Prompt instruction blocks (e.g. Node #30_18 "Text String (System Prompt)")
  if (title.includes('system prompt')) {
    return null;
  }

  // 3. Handle ComfySwitchNode / boolean router nodes (e.g. Node #30_28 & #30_21)
  if (/Switch/i.test(classType) || ('on_true' in inputs && 'on_false' in inputs)) {
    let switchVal: boolean | null = null;
    if (typeof inputs.switch === 'boolean') {
      switchVal = inputs.switch;
    } else if (Array.isArray(inputs.switch) && inputs.switch.length > 0) {
      const swNode = graph[String(inputs.switch[0])];
      if (typeof swNode?.inputs?.value === 'boolean') {
        switchVal = swNode.inputs.value;
      }
    }

    const branches =
      switchVal === false
        ? [inputs.on_false, inputs.on_true]
        : [inputs.on_true, inputs.on_false];

    for (const branch of branches) {
      if (typeof branch === 'string' && branch.trim()) {
        return branch.trim();
      }
      if (Array.isArray(branch) && branch.length > 0) {
        const resolved = resolvePromptTextFromNode(graph, String(branch[0]), new Set(visited));
        if (resolved && resolved.trim()) return resolved.trim();
      }
    }
    return null;
  }

  // 4. Handle StringConcatenate nodes (e.g. Node #30_27 LoRA Trigger Word or #30_17 System+User Prompt)
  if (/StringConcatenate|Concatenate/i.test(classType) || ('string_a' in inputs && 'string_b' in inputs)) {
    const resolveSide = (val: any): string | null => {
      if (typeof val === 'string') return val.trim() || null;
      if (Array.isArray(val) && val.length > 0) {
        return resolvePromptTextFromNode(graph, String(val[0]), new Set(visited));
      }
      return null;
    };

    const partA = resolveSide(inputs.string_a);
    const partB = resolveSide(inputs.string_b);

    // If this concatenation node is specifically appending the LoRA trigger word (COUCHY:TRIGGER),
    // return the primary user prompt (partA) so the user's original prompt is displayed cleanly.
    if (
      title.includes('couchy:trigger') ||
      title.includes('trigger word') ||
      title.includes('lora')
    ) {
      return partA || partB || null;
    }

    const nonEmpty = [partA, partB].filter((p): p is string => Boolean(p && p.trim()));
    if (nonEmpty.length === 0) return null;
    if (nonEmpty.length === 1) return nonEmpty[0];
    const delim = typeof inputs.delimiter === 'string' ? inputs.delimiter : ' ';
    return nonEmpty.join(delim).trim();
  }

  // 5. Direct scalar string inputs (e.g. Node #30_19 PrimitiveStringMultiline inputs.value, or CLIPTextEncode inputs.text)
  for (const field of ['value', 'text', 'text_g', 'text_l', 'prompt', 'positive', 'string']) {
    if (typeof inputs[field] === 'string' && inputs[field].trim().length > 0) {
      return inputs[field].trim();
    }
  }

  // 6. Follow upstream node links (e.g. CLIPTextEncode.inputs.text -> #30_28, PreviewAny.inputs.source -> #30_21, TextGenerate.inputs.prompt -> #30_17)
  for (const linkField of [
    'text',
    'source',
    'prompt',
    'positive',
    'conditioning',
    'conditioning_1',
    'conditioning_to',
    'clip_text',
    'string',
  ]) {
    const val = inputs[linkField];
    if (Array.isArray(val) && val.length > 0) {
      const resolved = resolvePromptTextFromNode(graph, String(val[0]), new Set(visited));
      if (resolved && resolved.trim()) {
        return resolved.trim();
      }
    }
  }

  return null;
}

/**
 * Walks ComfyUI API graph nodes (keyed by node ID -> { class_type, inputs }).
 */
export function extractFromApiGraph(
  graph: Record<string, any>,
  result: ParsedImageMetadata
): void {
  const positiveNodeIds = new Set<string>();
  const negativeNodeIds = new Set<string>();

  for (const [nodeId, node] of Object.entries(graph)) {
    if (!node || typeof node !== 'object') continue;
    const classType = String(node.class_type || '');
    const inputs = node.inputs || {};

    // Sampler nodes
    if (/KSampler|SamplerCustom|Efficient Loader/i.test(classType)) {
      if (inputs.seed !== undefined && result.seed === null) {
        result.seed = String(inputs.seed);
        result.provenance.seed = 'embedded_api';
      } else if (inputs.noise_seed !== undefined && result.seed === null) {
        result.seed = String(inputs.noise_seed);
        result.provenance.seed = 'embedded_api';
      }
      if (typeof inputs.steps === 'number' && result.steps === null) {
        result.steps = inputs.steps;
        result.provenance.steps = 'embedded_api';
      }
      if (typeof inputs.cfg === 'number' && result.cfg === null) {
        result.cfg = inputs.cfg;
        result.provenance.cfg = 'embedded_api';
      }
      if (typeof inputs.sampler_name === 'string' && result.sampler === null) {
        result.sampler = inputs.sampler_name;
        result.provenance.sampler = 'embedded_api';
      }
      if (typeof inputs.scheduler === 'string' && result.scheduler === null) {
        result.scheduler = inputs.scheduler;
        result.provenance.scheduler = 'embedded_api';
      }
      if (typeof inputs.denoise === 'number' && result.denoise === null) {
        result.denoise = inputs.denoise;
        result.provenance.denoise = 'embedded_api';
      }
      if (Array.isArray(inputs.positive) && inputs.positive.length > 0) {
        positiveNodeIds.add(String(inputs.positive[0]));
      }
      if (Array.isArray(inputs.negative) && inputs.negative.length > 0) {
        negativeNodeIds.add(String(inputs.negative[0]));
      }
    }

    // Latent size / Batch
    if (/EmptyLatentImage|EmptySD3LatentImage|Efficient Loader/i.test(classType)) {
      if (typeof inputs.batch_size === 'number' && result.batchSize === null) {
        result.batchSize = inputs.batch_size;
        result.provenance.batchSize = 'embedded_api';
      }
    }

    // Checkpoint / Diffusion / UNET Loaders
    if (/CheckpointLoader|UNETLoader|Eff\. Loader/i.test(classType)) {
      const ckpt = inputs.ckpt_name || inputs.unet_name || inputs.model_name;
      if (typeof ckpt === 'string' && ckpt !== 'None' && ckpt.trim() !== '') {
        if (!result.checkpointName) {
          result.checkpointName = cleanModelBasename(ckpt);
          result.provenance.checkpoint = 'embedded_api';
        }
        addModelIfUnique(result, {
          modelName: ckpt,
          modelType: /UNET/i.test(classType) ? 'diffusion' : 'checkpoint',
          modelHash: null,
          nodeId,
          nodeType: classType,
          provenance: 'embedded_api',
        });
      }
    }

    // VAE Loader
    if (/VAELoader/i.test(classType) || typeof inputs.vae_name === 'string') {
      const vae = inputs.vae_name;
      if (typeof vae === 'string' && vae !== 'None' && vae !== 'Baked VAE' && vae.trim() !== '') {
        if (!result.vaeName) {
          result.vaeName = cleanModelBasename(vae);
          result.provenance.vae = 'embedded_api';
        }
        addModelIfUnique(result, {
          modelName: vae,
          modelType: 'vae',
          modelHash: null,
          nodeId,
          nodeType: classType,
          provenance: 'embedded_api',
        });
      }
    }

    // ControlNet & Upscalers & CLIP
    if (/ControlNetLoader/i.test(classType) && typeof inputs.control_net_name === 'string') {
      addModelIfUnique(result, {
        modelName: inputs.control_net_name,
        modelType: 'controlnet',
        modelHash: null,
        nodeId,
        nodeType: classType,
        provenance: 'embedded_api',
      });
    }
    if (/UpscaleModelLoader/i.test(classType) && typeof inputs.model_name === 'string') {
      addModelIfUnique(result, {
        modelName: inputs.model_name,
        modelType: 'upscaler',
        modelHash: null,
        nodeId,
        nodeType: classType,
        provenance: 'embedded_api',
      });
    }
    if (/CLIPLoader|DualCLIPLoader/i.test(classType)) {
      for (const k of ['clip_name', 'clip_name1', 'clip_name2']) {
        if (typeof inputs[k] === 'string' && inputs[k].trim()) {
          addModelIfUnique(result, {
            modelName: inputs[k],
            modelType: 'clip',
            modelHash: null,
            nodeId,
            nodeType: classType,
            provenance: 'embedded_api',
          });
        }
      }
    }

    // Standard & Multi-LoRA Loaders (LoraLoader, LoraLoaderModelOnly, Power Lora Loader, CR LoRA Stack)
    if (typeof inputs.lora_name === 'string' && inputs.lora_name !== 'None' && inputs.lora_name.trim()) {
      const modelStr = typeof inputs.strength_model === 'number' ? inputs.strength_model : 1.0;
      const clipStr =
        typeof inputs.strength_clip === 'number' ? inputs.strength_clip : modelStr;
      addLoraIfUnique(result, {
        loraName: inputs.lora_name,
        loraPath: inputs.lora_name,
        loraHash: null,
        modelStrength: modelStr,
        clipStrength: clipStr,
        nodeId,
        nodeType: classType,
        provenance: 'embedded_api',
      });
    }

    // Multi-slot LoRA loaders (e.g. lora_1, lora_2, lora_name_1...)
    for (const [inputKey, inputVal] of Object.entries(inputs)) {
      if (/^lora_\d+$/i.test(inputKey) && inputVal && typeof inputVal === 'object') {
        const slot = inputVal as Record<string, any>;
        if (slot.on !== false && typeof slot.lora === 'string' && slot.lora !== 'None' && slot.lora.trim()) {
          const mStr = typeof slot.strength === 'number' ? slot.strength : 1.0;
          const cStr = typeof slot.strengthTwo === 'number' ? slot.strengthTwo : mStr;
          addLoraIfUnique(result, {
            loraName: slot.lora,
            loraPath: slot.lora,
            loraHash: null,
            modelStrength: mStr,
            clipStrength: cStr,
            nodeId,
            nodeType: classType,
            provenance: 'embedded_api',
          });
        }
      }
      const matchIdx = inputKey.match(/^lora_name_(\d+)$/i);
      if (matchIdx && typeof inputVal === 'string' && inputVal !== 'None' && inputVal.trim()) {
        const idx = matchIdx[1];
        const sw = inputs[`switch_${idx}`];
        if (sw !== 'Off' && sw !== false) {
          const mStr = Number(inputs[`model_weight_${idx}`] ?? inputs[`lora_wt_${idx}`] ?? 1.0);
          const cStr = Number(inputs[`clip_weight_${idx}`] ?? mStr);
          addLoraIfUnique(result, {
            loraName: inputVal,
            loraPath: inputVal,
            loraHash: null,
            modelStrength: isNaN(mStr) ? 1.0 : mStr,
            clipStrength: isNaN(cStr) ? 1.0 : cStr,
            nodeId,
            nodeType: classType,
            provenance: 'embedded_api',
          });
        }
      }
    }
  }

  // 1. Resolve positive and negative prompts by tracing upstream from KSampler's positive/negative inputs
  for (const id of positiveNodeIds) {
    const txt = resolvePromptTextFromNode(graph, id);
    if (txt && !result.positivePrompt) {
      result.positivePrompt = txt;
      result.provenance.positivePrompt = 'embedded_api';
    }
  }
  for (const id of negativeNodeIds) {
    const txt = resolvePromptTextFromNode(graph, id);
    if (txt && !result.negativePrompt) {
      result.negativePrompt = txt;
      result.provenance.negativePrompt = 'embedded_api';
    }
  }

  // 2. Fallback: look for explicit COUCHY:PROMPT or "User Prompt" primitive string nodes
  if (!result.positivePrompt) {
    for (const [, node] of Object.entries(graph)) {
      if (!node || typeof node !== 'object') continue;
      const title = String(node._meta?.title || '').toLowerCase();
      const val = node.inputs?.value ?? node.inputs?.text ?? node.inputs?.string;
      if (
        (title.includes('couchy:prompt') || title.includes('user prompt')) &&
        typeof val === 'string' &&
        val.trim().length > 0
      ) {
        result.positivePrompt = val.trim();
        result.provenance.positivePrompt = 'embedded_api';
        break;
      }
    }
  }

  // 3. Fallback scan over CLIPTextEncode and non-system PrimitiveStringMultiline nodes
  if (!result.positivePrompt) {
    for (const [nodeId, node] of Object.entries(graph)) {
      if (!node || typeof node !== 'object') continue;
      const classType = String(node.class_type || '');
      const title = String(node._meta?.title || '').toLowerCase();
      if (title.includes('system prompt')) continue;

      if (/CLIPTextEncode|PrimitiveString/i.test(classType)) {
        const resolved = resolvePromptTextFromNode(graph, nodeId);
        if (resolved && resolved.trim().length > 0) {
          if (!result.positivePrompt && !title.includes('negative')) {
            result.positivePrompt = resolved.trim();
            result.provenance.positivePrompt = 'embedded_api';
          } else if (!result.negativePrompt && resolved.trim() !== result.positivePrompt) {
            result.negativePrompt = resolved.trim();
            result.provenance.negativePrompt = 'embedded_api';
          }
        }
      }
    }
  }
}
