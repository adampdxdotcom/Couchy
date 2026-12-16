import fs from 'fs';
import path from 'path';
import { db } from '../db.ts';
import { appConfig } from '../config.ts';
import {
  copyImageMetadataToDerivedImage,
  resolveImageDiskPath,
} from './scannerService.ts';
import {
  markPromptSubmitted,
  notifyImageIndexed,
  registerQueuedPromptSeriesTarget,
} from './comfyuiLiveMonitor.ts';
import {
  compileUpscaleWorkflow,
  injectGenerationParamsIntoGraph,
  injectLorasIntoGraph,
  injectPositivePromptIntoGraph,
  type EditableGenerationParams,
} from './workflowCompilerService.ts';
import { attachUpscaledImageToSeries } from './seriesService.ts';
import { describeInspectorParamChanges } from './seriesChatSnapshotUtils.ts';
import {
  getConfirmedCharacterForImage,
  pollComfyPromptCompletion,
  postComfyPrompt,
  testComfyUiConnection,
  type PollComfyPromptOptions,
  type PolledComfyOutputResult,
} from './comfyuiClientPoller.ts';
import {
  convertVisualWorkflowToApi,
  validateWorkflowReproduction,
} from './comfyuiReproductionValidator.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';

export {
  convertVisualWorkflowToApi,
  pollComfyPromptCompletion,
  testComfyUiConnection,
  validateWorkflowReproduction,
  type PollComfyPromptOptions,
  type PolledComfyOutputResult,
};

/**
 * Submits a validated workflow to ComfyUI and records a reproduction_jobs entry.
 * If positivePrompt is provided, injects it into the workflow's positive prompt node
 * while preserving the original seed and parameters from the embedded metadata.
 */
export async function submitWorkflowReproduction(params: {
  imageId?: number;
  workflowId?: number;
  positivePrompt?: string;
  loras?: Array<{ loraName: string; modelStrength: number; clipStrength?: number }>;
  generationParams?: EditableGenerationParams;
}): Promise<any> {
  const validation = await validateWorkflowReproduction({
    imageId: params.imageId,
    workflowId: params.workflowId,
  });
  if (!validation.apiPromptPayload) {
    throw new Error('Workflow does not have a valid API prompt graph for execution.');
  }
  if (!validation.comfyuiOnline) {
    throw new Error('ComfyUI is offline. Verify connection settings before submitting.');
  }

  // If the caller provided an edited LoRA list or overridden checkpoint/VAE, ignore missing-model checks for replaced models
  const activeEditedLoraKeys = Array.isArray(params.loras)
    ? new Set(
        params.loras
          .map((l) => (l.loraName || '').trim().toLowerCase())
          .filter(Boolean)
      )
    : null;
  const hasCheckpointOverride = Boolean(params.generationParams?.checkpointName?.trim());
  const hasVaeOverride = Boolean(params.generationParams?.vaeName?.trim());

  const missingDeps = validation.requiredModels
    .filter((m) => {
      if (m.status !== 'missing') return false;
      if (activeEditedLoraKeys && m.modelType === 'lora') {
        return activeEditedLoraKeys.has(m.name.trim().toLowerCase());
      }
      if (hasCheckpointOverride && (m.modelType === 'checkpoint' || m.modelType === 'diffusion')) {
        return false;
      }
      if (hasVaeOverride && m.modelType === 'vae') {
        return false;
      }
      return true;
    })
    .map((m) => m.name);

  if (missingDeps.length > 0) {
    throw new Error(`Cannot run workflow with missing models: ${missingDeps.join(', ')}`);
  }

  // Clone the API prompt payload and inject edited positivePrompt / loras / generationParams if provided
  const promptPayload: Record<string, any> = JSON.parse(
    JSON.stringify(validation.apiPromptPayload)
  );

  let origPrompt: string | null = null;
  if (params.imageId) {
    const metaRow = db
      .prepare('SELECT positive_prompt FROM image_metadata WHERE image_id = ?')
      .get(params.imageId) as { positive_prompt?: string | null } | undefined;
    origPrompt = metaRow?.positive_prompt ?? null;
  }

  const changedStats = describeInspectorParamChanges(params.imageId, {
    loras: params.loras,
    generationParams: params.generationParams,
  });

  if (typeof params.positivePrompt === 'string') {
    injectPositivePromptIntoGraph(promptPayload, params.positivePrompt, origPrompt);
  }

  if (Array.isArray(params.loras)) {
    injectLorasIntoGraph(promptPayload, params.loras);
  }

  if (params.generationParams && typeof params.generationParams === 'object') {
    injectGenerationParamsIntoGraph(promptPayload, params.generationParams);
  }

  const resolvedWorkflowId = validation.workflowId || params.workflowId || 0;

  const info = db
    .prepare(
      `INSERT INTO reproduction_jobs
        (source_image_id, workflow_id, status, readiness_status, missing_dependencies_json)
       VALUES (?, ?, 'queued', ?, ?)`
    )
    .run(
      params.imageId ?? null,
      resolvedWorkflowId,
      validation.readinessStatus,
      JSON.stringify(missingDeps)
    );
  const jobId = Number(info.lastInsertRowid);

  try {
    const promptId = await postComfyPrompt(promptPayload, {
      fallbackPrefix: 'prompt',
      rejectionLabel: 'prompt',
    });

    db.prepare(
      `UPDATE reproduction_jobs
       SET comfyui_prompt_id = ?, status = 'running'
       WHERE id = ?`
    ).run(promptId, jobId);

    markPromptSubmitted(promptId);

    let sourceCharacterId: number | null = null;
    if (params.imageId) {
      const charInfo = getConfirmedCharacterForImage(params.imageId);
      sourceCharacterId = charInfo.characterId;

      registerQueuedPromptSeriesTarget(promptId, {
        sourceImageId: params.imageId,
        characterId: sourceCharacterId,
        characterName: charInfo.characterName,
        prompt:
          typeof params.positivePrompt === 'string' && params.positivePrompt.trim()
            ? params.positivePrompt.trim()
            : `Run Workflow from Image #${params.imageId}`,
        isUpscale: true,
      });
    }

    // Poll ComfyUI /history/<prompt_id> in the background via unified poller
    pollComfyPromptCompletion({
      promptId,
      characterId: sourceCharacterId,
      maxAttempts: 480,
      onSuccess: ({ outputImageIds }) => {
        if (params.imageId) {
          for (const derivedId of outputImageIds) {
            if (derivedId !== params.imageId) {
              attachUpscaledImageToSeries(params.imageId, derivedId, {
                sourcePrompt: origPrompt,
                nextPrompt:
                  typeof params.positivePrompt === 'string' ? params.positivePrompt : undefined,
                changedStats,
              });
            }
          }
          notifyImageIndexed();
        }
        db.prepare(
          `UPDATE reproduction_jobs
           SET status = 'completed',
               output_image_ids_json = ?,
               completed_at = datetime('now')
           WHERE id = ?`
        ).run(JSON.stringify(outputImageIds), jobId);
      },
      onError: (errMsg) => {
        db.prepare(
          `UPDATE reproduction_jobs
           SET status = 'failed', execution_error = ?, completed_at = datetime('now')
           WHERE id = ?`
        ).run(errMsg, jobId);
      },
      onTimeout: () => {
        db.prepare(
          `UPDATE reproduction_jobs
           SET status = 'failed',
               execution_error = 'Job left ComfyUI queue or timed out before completing',
               completed_at = datetime('now')
           WHERE id = ? AND status IN ('queued', 'running')`
        ).run(jobId);
      },
    });

    return db.prepare('SELECT * FROM reproduction_jobs WHERE id = ?').get(jobId);
  } catch (err: unknown) {
    db.prepare(
      `UPDATE reproduction_jobs
       SET status = 'failed', execution_error = ?, completed_at = datetime('now')
       WHERE id = ?`
    ).run(getErrorMessage(err, 'Submission failed'), jobId);
    throw err;
  }
}

/**
 * Uploads an existing indexed gallery image to ComfyUI and executes the internal
 * upscale workflow (`src/server/workflows/upscale_workflow.json`) at targetMegapixels.
 */
export async function submitImageUpscale(params: {
  imageId: number;
  targetMegapixels: number;
}): Promise<{ promptId: string; targetMegapixels: number; sourceFilename: string }> {
  const imgRow = db
    .prepare(
      'SELECT id, relative_path, filename, is_missing, COALESCE(is_uploaded_reference, 0) AS is_uploaded_reference FROM images WHERE id = ?'
    )
    .get(params.imageId) as
    | {
        id: number;
        relative_path: string;
        filename: string;
        is_missing: number;
        is_uploaded_reference: number;
      }
    | undefined;

  if (!imgRow) {
    throw new Error('Image not found.');
  }

  const origPath = resolveImageDiskPath(imgRow);
  if (imgRow.is_missing || !fs.existsSync(origPath)) {
    throw new Error('Original image file is missing on disk.');
  }

  const conn = await testComfyUiConnection();
  if (!conn.online) {
    throw new Error('ComfyUI is offline. Verify connection settings before upscaling.');
  }

  const targetMp = Math.max(0.5, Math.min(10.0, Number(params.targetMegapixels) || 6.0));

  // Upload the source image to ComfyUI's input/ directory so LoadImage resolves reliably
  let loadFilename = imgRow.filename;
  let loadSubfolder =
    path.dirname(imgRow.relative_path) === '.' ? '' : path.dirname(imgRow.relative_path);
  let loadSourceType: 'input' | 'output' = 'output';

  try {
    const fileBuf = fs.readFileSync(origPath);
    const form = new FormData();
    form.append('image', new Blob([fileBuf]), path.basename(origPath));
    form.append('overwrite', 'true');
    form.append('type', 'input');

    const uploadRes = await fetch(`${appConfig.comfyuiUrl}/upload/image`, {
      method: 'POST',
      body: form,
    });
    if (uploadRes.ok) {
      const upJson = (await uploadRes.json()) as { name?: string; subfolder?: string };
      if (upJson?.name) {
        loadFilename = upJson.name;
        loadSubfolder = upJson.subfolder || '';
        loadSourceType = 'input';
      }
    }
  } catch {
    // Fall back to direct [output] reference if /upload/image fails
  }

  const baseStem = path.basename(imgRow.filename, path.extname(imgRow.filename));
  const upscalePayload = compileUpscaleWorkflow({
    imageFilename: loadFilename,
    subfolder: loadSubfolder,
    sourceType: loadSourceType,
    targetMegapixels: targetMp,
    filenamePrefix: `${baseStem}_upscaled`,
  });

  const promptId = await postComfyPrompt(upscalePayload, {
    fallbackPrefix: 'upscale',
    rejectionLabel: 'upscale workflow',
  });

  const { characterId: sourceCharacterId, characterName } = getConfirmedCharacterForImage(
    params.imageId
  );

  registerQueuedPromptSeriesTarget(promptId, {
    sourceImageId: params.imageId,
    characterId: sourceCharacterId,
    characterName,
    prompt: `Upscale ${imgRow.filename} to ${targetMp.toFixed(1)} MP`,
    isUpscale: true,
  });

  markPromptSubmitted(promptId);
  pollComfyPromptCompletion({
    promptId,
    characterId: sourceCharacterId,
    onSuccess: ({ outputImageIds }) => {
      for (const derivedId of outputImageIds) {
        if (derivedId !== params.imageId) {
          copyImageMetadataToDerivedImage(params.imageId, derivedId);
          attachUpscaledImageToSeries(params.imageId, derivedId, {
            noteOverride: `Upscaled to ${targetMp.toFixed(1)} MP in Inspector`,
          });
        }
      }
    },
    onError: (errMsg) => {
      console.warn(`Image upscale failed for image #${params.imageId}:`, errMsg);
    },
  });

  return {
    promptId,
    targetMegapixels: targetMp,
    sourceFilename: imgRow.filename,
  };
}
