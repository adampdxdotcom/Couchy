import { readPngTextChunks } from './metadata/pngChunkReader.ts';
import { extractFromApiGraph } from './metadata/comfyApiGraphExtractor.ts';
import {
  extractFromParametersText,
  extractFromVisualWorkflow,
} from './metadata/visualAndParametersExtractor.ts';
import type {
  ExtractedLora,
  ExtractedModelDep,
  ParsedImageMetadata,
} from './metadata/pngMetadataTypes.ts';

export type { ExtractedLora, ExtractedModelDep, ParsedImageMetadata };
export { readPngTextChunks };

/**
 * Extracts generation parameters, LoRAs, and model dependencies from pre-read PNG text chunks.
 */
export function parseImageMetadataFromChunks(rawChunks: Record<string, string>): ParsedImageMetadata {
  const result: ParsedImageMetadata = {
    rawChunks,
    visualWorkflowJson: null,
    apiWorkflowJson: null,
    positivePrompt: null,
    negativePrompt: null,
    seed: null,
    steps: null,
    cfg: null,
    sampler: null,
    scheduler: null,
    denoise: null,
    batchSize: null,
    batchIndex: null,
    generationDate: rawChunks['Creation Time'] || rawChunks['date:create'] || null,
    checkpointName: null,
    checkpointHash: null,
    vaeName: null,
    loras: [],
    models: [],
    missingFields: [],
    provenance: {},
  };

  // 1. Inspect ComfyUI API format ('prompt' chunk)
  if (rawChunks.prompt) {
    try {
      const parsedPrompt = JSON.parse(rawChunks.prompt);
      if (parsedPrompt && typeof parsedPrompt === 'object') {
        result.apiWorkflowJson = rawChunks.prompt;
        extractFromApiGraph(parsedPrompt, result);
      }
    } catch {
      // keep raw chunk even if JSON is non-standard
    }
  }

  // 2. Inspect ComfyUI Visual format ('workflow' chunk)
  if (rawChunks.workflow) {
    try {
      const parsedWorkflow = JSON.parse(rawChunks.workflow);
      if (parsedWorkflow && typeof parsedWorkflow === 'object') {
        result.visualWorkflowJson = rawChunks.workflow;
        extractFromVisualWorkflow(parsedWorkflow, result);
      }
    } catch {
      // preserve raw chunk
    }
  }

  // 3. Fallback: Automatic1111 / ComfyUI 'parameters' text chunk
  if (rawChunks.parameters) {
    extractFromParametersText(rawChunks.parameters, result);
  }

  // Record missing core fields honestly without inventing values
  const coreCheck: [keyof ParsedImageMetadata, string][] = [
    ['positivePrompt', 'positive_prompt'],
    ['seed', 'seed'],
    ['steps', 'steps'],
    ['cfg', 'cfg'],
    ['sampler', 'sampler'],
    ['checkpointName', 'checkpoint'],
  ];
  for (const [prop, label] of coreCheck) {
    if (result[prop] === null || result[prop] === undefined || result[prop] === '') {
      result.missingFields.push(label);
    }
  }

  return result;
}

/**
 * Extracts generation parameters, LoRAs, and model dependencies from PNG/image files.
 */
export function parseImageMetadata(filePath: string): ParsedImageMetadata {
  const rawChunks = readPngTextChunks(filePath);
  return parseImageMetadataFromChunks(rawChunks);
}
