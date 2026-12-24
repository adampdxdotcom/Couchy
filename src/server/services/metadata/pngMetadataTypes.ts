import type { ModelType, ProvenanceSource } from '../../../shared/types.ts';

export interface ExtractedLora {
  loraName: string;
  loraPath: string | null;
  loraHash: string | null;
  modelStrength: number;
  clipStrength: number;
  nodeId: string | null;
  nodeType: string | null;
  provenance: ProvenanceSource;
}

export interface ExtractedModelDep {
  modelName: string;
  modelType: ModelType;
  modelHash: string | null;
  nodeId: string | null;
  nodeType: string | null;
  provenance: ProvenanceSource;
}

export interface ParsedImageMetadata {
  rawChunks: Record<string, string>;
  visualWorkflowJson: string | null;
  apiWorkflowJson: string | null;
  positivePrompt: string | null;
  negativePrompt: string | null;
  seed: string | null;
  steps: number | null;
  cfg: number | null;
  sampler: string | null;
  scheduler: string | null;
  denoise: number | null;
  batchSize: number | null;
  batchIndex: number | null;
  generationDate: string | null;
  checkpointName: string | null;
  checkpointHash: string | null;
  vaeName: string | null;
  loras: ExtractedLora[];
  models: ExtractedModelDep[];
  missingFields: string[];
  provenance: Record<string, ProvenanceSource>;
}

export function cleanModelBasename(rawName: string): string {
  return rawName.trim().replace(/\\/g, '/').split('/').pop() || rawName.trim();
}

export function addLoraIfUnique(result: ParsedImageMetadata, lora: ExtractedLora): void {
  if (!lora.loraName || lora.loraName === 'None') return;
  const basename = cleanModelBasename(lora.loraName);
  const exists = result.loras.some(
    (l) =>
      cleanModelBasename(l.loraName).toLowerCase() === basename.toLowerCase() &&
      l.nodeId === lora.nodeId
  );
  if (!exists) {
    result.loras.push({
      ...lora,
      loraName: basename,
      loraPath: lora.loraPath || lora.loraName,
    });
    result.models.push({
      modelName: basename,
      modelType: 'lora',
      modelHash: lora.loraHash,
      nodeId: lora.nodeId,
      nodeType: lora.nodeType,
      provenance: lora.provenance,
    });
  }
}

export function addModelIfUnique(result: ParsedImageMetadata, model: ExtractedModelDep): void {
  if (!model.modelName || model.modelName === 'None') return;
  const basename = cleanModelBasename(model.modelName);
  const exists = result.models.some(
    (m) =>
      cleanModelBasename(m.modelName).toLowerCase() === basename.toLowerCase() &&
      m.modelType === model.modelType
  );
  if (!exists) {
    result.models.push({
      ...model,
      modelName: basename,
    });
  }
}
