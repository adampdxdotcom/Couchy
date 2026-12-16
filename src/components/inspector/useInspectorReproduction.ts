import { useCallback, useMemo, useState } from 'react';
import { api } from '../../api/client.ts';
import { matchAspectRatioPreset } from '../../shared/utils.ts';
import type { ImageLoraRecord, ImageRecord } from '../../shared/types.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';

export interface InspectorEditableGenParams {
  checkpointName: string;
  vaeName: string;
  seed: string;
  steps: string;
  cfg: string;
  sampler: string;
  scheduler: string;
  denoise: string;
  batchSize: string;
  aspectRatio: string;
}

/** Builds editable string form state from a stored image's generation parameters. */
export function buildEditableGenParamsFromImage(img: ImageRecord): InspectorEditableGenParams {
  return {
    checkpointName: img.checkpointName || '',
    vaeName: img.vaeName || '',
    seed: img.seed !== null && img.seed !== undefined ? String(img.seed) : '',
    steps: img.steps !== null && img.steps !== undefined ? String(img.steps) : '',
    cfg: img.cfg !== null && img.cfg !== undefined ? String(img.cfg) : '',
    sampler: img.sampler || '',
    scheduler: img.scheduler || '',
    denoise: img.denoise !== null && img.denoise !== undefined ? String(img.denoise) : '1',
    batchSize: img.batchSize !== null && img.batchSize !== undefined ? String(img.batchSize) : '1',
    aspectRatio: matchAspectRatioPreset(img.width, img.height) || '',
  };
}

function getSuggestedUpscaleMp(mp: number): number {
  const doubled = Math.round(mp * 4) / 2;
  return Math.max(4.0, Math.min(10.0, doubled));
}

function getImageMegapixels(img: Pick<ImageRecord, 'width' | 'height'>): number {
  return img.width > 0 && img.height > 0 ? (img.width * img.height) / 1_000_000 : 1.0;
}

interface UseInspectorReproductionParams {
  initialImage: ImageRecord;
  activeImage: ImageRecord;
  refreshActiveDetail: (targetId?: number, explicitSeriesId?: number | null) => void;
  onUpdated: () => void | Promise<void>;
}

/**
 * Owns editable prompt/LoRA/generation parameter state, notes saving,
 * ComfyUI workflow reproduction dispatch, and upscale target/dispatch actions.
 */
export function useInspectorReproduction({
  initialImage,
  activeImage,
  refreshActiveDetail,
  onUpdated,
}: UseInspectorReproductionParams) {
  const [editablePositivePrompt, setEditablePositivePrompt] = useState(
    initialImage.positivePrompt || ''
  );
  const [editableLoras, setEditableLoras] = useState<ImageLoraRecord[]>(initialImage.loras || []);
  const [editableGenParams, setEditableGenParams] = useState<InspectorEditableGenParams>(() =>
    buildEditableGenParamsFromImage(initialImage)
  );
  const [notes, setNotes] = useState(initialImage.notes);

  const [isRunningWorkflow, setIsRunningWorkflow] = useState(false);
  const [isUpscalingImage, setIsUpscalingImage] = useState(false);
  const [reproStatusMsg, setReproStatusMsg] = useState<string | null>(null);
  const [reproStatusIsError, setReproStatusIsError] = useState(false);

  const currentMegapixels = getImageMegapixels(activeImage);
  const [upscaleTargetMp, setUpscaleTargetMp] = useState<number>(() =>
    getSuggestedUpscaleMp(currentMegapixels)
  );

  const resetFromOuterImage = useCallback((img: ImageRecord) => {
    setEditablePositivePrompt(img.positivePrompt || '');
    setEditableLoras(img.loras || []);
    setEditableGenParams(buildEditableGenParamsFromImage(img));
  }, []);

  const syncFromDetailImage = useCallback((img: ImageRecord) => {
    setEditablePositivePrompt(img.positivePrompt || '');
    setEditableLoras(img.loras || []);
    setEditableGenParams(buildEditableGenParamsFromImage(img));
    setNotes(img.notes || '');
    setUpscaleTargetMp(getSuggestedUpscaleMp(getImageMegapixels(img)));
  }, []);

  const clearReproStatus = useCallback(() => {
    setReproStatusMsg(null);
    setReproStatusIsError(false);
  }, []);

  const handleSaveNotes = async () => {
    await api.updateImageAnnotations(activeImage.id, { notes });
    refreshActiveDetail(activeImage.id);
    onUpdated();
  };

  const handleRunWorkflow = async () => {
    setIsRunningWorkflow(true);
    setReproStatusMsg(null);
    setReproStatusIsError(false);
    try {
      const parsedSteps = Number(editableGenParams.steps);
      const parsedCfg = Number(editableGenParams.cfg);
      const parsedDenoise = Number(editableGenParams.denoise);
      const parsedBatch = Number(editableGenParams.batchSize);
      const originalAspectRatio = matchAspectRatioPreset(activeImage.width, activeImage.height) || '';
      const nextAspectRatio = editableGenParams.aspectRatio.trim();
      const aspectRatioOverride =
        nextAspectRatio && nextAspectRatio !== originalAspectRatio ? nextAspectRatio : null;

      const res = await api.submitReproduction({
        imageId: activeImage.id,
        workflowId: activeImage.workflowId ?? undefined,
        positivePrompt: editablePositivePrompt,
        loras: editableLoras.map((l) => ({
          loraName: l.loraName,
          modelStrength: Number(l.modelStrength ?? 1.0),
          clipStrength: Number(l.clipStrength ?? l.modelStrength ?? 1.0),
        })),
        generationParams: {
          checkpointName: editableGenParams.checkpointName.trim() || null,
          vaeName: editableGenParams.vaeName.trim() || null,
          seed: editableGenParams.seed.trim() || null,
          steps:
            editableGenParams.steps.trim() !== '' && Number.isFinite(parsedSteps)
              ? parsedSteps
              : null,
          cfg:
            editableGenParams.cfg.trim() !== '' && Number.isFinite(parsedCfg) ? parsedCfg : null,
          sampler: editableGenParams.sampler.trim() || null,
          scheduler: editableGenParams.scheduler.trim() || null,
          denoise:
            editableGenParams.denoise.trim() !== '' && Number.isFinite(parsedDenoise)
              ? parsedDenoise
              : null,
          batchSize:
            editableGenParams.batchSize.trim() !== '' && Number.isFinite(parsedBatch)
              ? parsedBatch
              : null,
          aspectRatio: aspectRatioOverride,
        },
      });
      setReproStatusIsError(false);
      setReproStatusMsg(
        `Submitted to ComfyUI — will stack automatically on completion (Prompt ID: ${res.job.comfyui_prompt_id})`
      );
      onUpdated();
    } catch (err: unknown) {
      setReproStatusIsError(true);
      setReproStatusMsg(getErrorMessage(err, 'Failed to run workflow'));
    } finally {
      setIsRunningWorkflow(false);
    }
  };

  const handleUpscaleImage = async () => {
    setIsUpscalingImage(true);
    setReproStatusMsg(null);
    setReproStatusIsError(false);
    try {
      const res = await api.upscaleImage(activeImage.id, upscaleTargetMp);
      setReproStatusIsError(false);
      setReproStatusMsg(
        `Upscale queued at ${res.targetMegapixels.toFixed(1)} MP — will stack automatically on completion`
      );
      onUpdated();
    } catch (err: unknown) {
      setReproStatusIsError(true);
      setReproStatusMsg(getErrorMessage(err, 'Failed to queue image upscale'));
    } finally {
      setIsUpscalingImage(false);
    }
  };

  const estimatedUpscaleDims = useMemo(() => {
    const w = activeImage.width || 1024;
    const h = activeImage.height || 1024;
    const ratio = w / h;
    const targetPixels = upscaleTargetMp * 1_000_000;
    return {
      estW: Math.round(Math.sqrt(targetPixels * ratio)),
      estH: Math.round(Math.sqrt(targetPixels / ratio)),
    };
  }, [activeImage.height, activeImage.width, upscaleTargetMp]);

  return {
    editablePositivePrompt,
    setEditablePositivePrompt,
    editableLoras,
    setEditableLoras,
    editableGenParams,
    setEditableGenParams,
    notes,
    setNotes,
    isRunningWorkflow,
    isUpscalingImage,
    reproStatusMsg,
    reproStatusIsError,
    currentMegapixels,
    upscaleTargetMp,
    setUpscaleTargetMp,
    estimatedUpscaleDims,
    resetFromOuterImage,
    syncFromDetailImage,
    clearReproStatus,
    handleSaveNotes,
    handleRunWorkflow,
    handleUpscaleImage,
  };
}
