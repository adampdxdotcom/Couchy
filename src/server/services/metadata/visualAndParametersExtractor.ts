import {
  addLoraIfUnique,
  addModelIfUnique,
  cleanModelBasename,
  type ParsedImageMetadata,
} from './pngMetadataTypes.ts';

/**
 * Walks ComfyUI visual workflow JSON (nodes[] and widgets_values[]).
 */
export function extractFromVisualWorkflow(
  workflow: Record<string, any>,
  result: ParsedImageMetadata
): void {
  const nodes = Array.isArray(workflow.nodes) ? workflow.nodes : [];
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const nodeId = String(node.id ?? '');
    const nodeType = String(node.type || '');
    const title = String(node.title || '').toLowerCase();
    const widgets = Array.isArray(node.widgets_values) ? node.widgets_values : [];

    if (/CheckpointLoaderSimple|CheckpointLoader|UNETLoader/i.test(nodeType) && typeof widgets[0] === 'string') {
      if (!result.checkpointName && widgets[0].trim()) {
        result.checkpointName = cleanModelBasename(widgets[0]);
        result.provenance.checkpoint = 'visual_workflow';
      }
      addModelIfUnique(result, {
        modelName: widgets[0],
        modelType: /UNET/i.test(nodeType) ? 'diffusion' : 'checkpoint',
        modelHash: null,
        nodeId,
        nodeType,
        provenance: 'visual_workflow',
      });
    }

    if (/VAELoader/i.test(nodeType) && typeof widgets[0] === 'string') {
      if (!result.vaeName) {
        result.vaeName = cleanModelBasename(widgets[0]);
        result.provenance.vae = 'visual_workflow';
      }
      addModelIfUnique(result, {
        modelName: widgets[0],
        modelType: 'vae',
        modelHash: null,
        nodeId,
        nodeType,
        provenance: 'visual_workflow',
      });
    }

    if (/LoraLoader/i.test(nodeType) && typeof widgets[0] === 'string') {
      const mStr = typeof widgets[1] === 'number' ? widgets[1] : 1.0;
      const cStr = typeof widgets[2] === 'number' ? widgets[2] : mStr;
      addLoraIfUnique(result, {
        loraName: widgets[0],
        loraPath: widgets[0],
        loraHash: null,
        modelStrength: mStr,
        clipStrength: cStr,
        nodeId,
        nodeType,
        provenance: 'visual_workflow',
      });
    }

    if (/Power Lora Loader/i.test(nodeType)) {
      for (const w of widgets) {
        if (w && typeof w === 'object' && w.on !== false && typeof w.lora === 'string') {
          const mStr = typeof w.strength === 'number' ? w.strength : 1.0;
          const cStr = typeof w.strengthTwo === 'number' ? w.strengthTwo : mStr;
          addLoraIfUnique(result, {
            loraName: w.lora,
            loraPath: w.lora,
            loraHash: null,
            modelStrength: mStr,
            clipStrength: cStr,
            nodeId,
            nodeType,
            provenance: 'visual_workflow',
          });
        }
      }
    }

    if (/KSampler/i.test(nodeType) && widgets.length >= 6) {
      if (result.seed === null && (typeof widgets[0] === 'number' || typeof widgets[0] === 'string')) {
        result.seed = String(widgets[0]);
        result.provenance.seed = 'visual_workflow';
      }
      if (result.steps === null && typeof widgets[2] === 'number') {
        result.steps = widgets[2];
        result.provenance.steps = 'visual_workflow';
      }
      if (result.cfg === null && typeof widgets[3] === 'number') {
        result.cfg = widgets[3];
        result.provenance.cfg = 'visual_workflow';
      }
      if (result.sampler === null && typeof widgets[4] === 'string') {
        result.sampler = widgets[4];
        result.provenance.sampler = 'visual_workflow';
      }
      if (result.scheduler === null && typeof widgets[5] === 'string') {
        result.scheduler = widgets[5];
        result.provenance.scheduler = 'visual_workflow';
      }
      if (result.denoise === null && typeof widgets[6] === 'number') {
        result.denoise = widgets[6];
        result.provenance.denoise = 'visual_workflow';
      }
    }

    if (/PrimitiveString/i.test(nodeType) && typeof widgets[0] === 'string' && widgets[0].trim()) {
      if (title.includes('user prompt') && !result.positivePrompt) {
        result.positivePrompt = widgets[0].trim();
        result.provenance.positivePrompt = 'visual_workflow';
      }
    }

    if (/CLIPTextEncode/i.test(nodeType) && typeof widgets[0] === 'string' && widgets[0].trim()) {
      if (title.includes('neg') && !result.negativePrompt) {
        result.negativePrompt = widgets[0];
        result.provenance.negativePrompt = 'visual_workflow';
      } else if (!result.positivePrompt) {
        result.positivePrompt = widgets[0];
        result.provenance.positivePrompt = 'visual_workflow';
      } else if (!result.negativePrompt && widgets[0] !== result.positivePrompt) {
        result.negativePrompt = widgets[0];
        result.provenance.negativePrompt = 'visual_workflow';
      }
    }
  }
}

/**
 * Fallback parser for Automatic1111 / ComfyUI 'parameters' chunk text.
 */
export function extractFromParametersText(rawText: string, result: ParsedImageMetadata): void {
  const lines = rawText.split('\n');
  const negIdx = lines.findIndex((l) => l.startsWith('Negative prompt:'));
  const stepsIdx = lines.findIndex((l) => /^Steps:\s*\d+/i.test(l));

  if (!result.positivePrompt && (negIdx > 0 || stepsIdx > 0)) {
    const endPos = negIdx !== -1 ? negIdx : stepsIdx;
    result.positivePrompt = lines.slice(0, endPos).join('\n').trim();
    result.provenance.positivePrompt = 'a1111_parameters';
  }
  if (!result.negativePrompt && negIdx !== -1) {
    const endNeg = stepsIdx !== -1 ? stepsIdx : lines.length;
    result.negativePrompt = lines
      .slice(negIdx, endNeg)
      .join('\n')
      .replace(/^Negative prompt:\s*/i, '')
      .trim();
    result.provenance.negativePrompt = 'a1111_parameters';
  }
  if (stepsIdx !== -1) {
    const kvLine = lines.slice(stepsIdx).join(' ');
    const stepsMatch = kvLine.match(/Steps:\s*(\d+)/i);
    if (stepsMatch && result.steps === null) {
      result.steps = Number(stepsMatch[1]);
      result.provenance.steps = 'a1111_parameters';
    }
    const samplerMatch = kvLine.match(/Sampler:\s*([^,]+)/i);
    if (samplerMatch && result.sampler === null) {
      result.sampler = samplerMatch[1].trim();
      result.provenance.sampler = 'a1111_parameters';
    }
    const cfgMatch = kvLine.match(/CFG scale:\s*([\d.]+)/i);
    if (cfgMatch && result.cfg === null) {
      result.cfg = Number(cfgMatch[1]);
      result.provenance.cfg = 'a1111_parameters';
    }
    const seedMatch = kvLine.match(/Seed:\s*(\d+)/i);
    if (seedMatch && result.seed === null) {
      result.seed = seedMatch[1];
      result.provenance.seed = 'a1111_parameters';
    }
    const modelMatch = kvLine.match(/Model:\s*([^,]+)/i);
    if (modelMatch && result.checkpointName === null) {
      result.checkpointName = cleanModelBasename(modelMatch[1]);
      result.provenance.checkpoint = 'a1111_parameters';
    }
    const hashMatch = kvLine.match(/Model hash:\s*([a-fA-F0-9]+)/i);
    if (hashMatch && result.checkpointHash === null) {
      result.checkpointHash = hashMatch[1];
    }
  }
}
