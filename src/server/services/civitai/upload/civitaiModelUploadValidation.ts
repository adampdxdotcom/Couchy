import path from 'path';
import { db } from '../../../db.ts';
import { appConfig } from '../../../config.ts';
import type { CivitaiMcpClientDeps } from '../core/civitaiMcpClient.ts';
import type { CivitaiTrpcClientDeps } from '../core/civitaiTrpcClient.ts';
import {
  CIVITAI_ATTESTATION_BASE_MODELS,
  CIVITAI_COMMERCIAL_USE_OPTIONS,
  resolveConfinedLocalModelPath,
} from './civitaiModelDraftsService.ts';
import {
  buildCivitaiPaidAccessPayload,
  normalizeCivitaiAvailability,
  normalizeCivitaiBaseModelType,
  normalizeCivitaiCheckpointType,
  normalizeCivitaiModelType,
  normalizeCivitaiUsageControl,
  normalizeStrengthSettings,
  parseOptionalEpochs,
} from '../models/civitaiModelOptions.ts';
import { sanitizeArticleHtml } from '../articles/civitaiArticleHtmlPreservation.ts';
import { CIVITAI_MAX_POST_IMAGES } from '../sharing/civitaiShareStackEligibility.ts';
import type { CivitaiShareUploadMode } from '../../../../shared/apiTypes.ts';
import type {
  CivitaiBaseModelType,
  CivitaiCheckpointType,
  CivitaiCommercialUseOption,
  CivitaiModelAvailability,
  CivitaiModelType,
  CivitaiModelUploadRequest,
  CivitaiUploadStepKey,
  CivitaiUploadStepState,
  CivitaiUsageControl,
  CivitaiVersionStrengthSettings,
} from '../../../../shared/civitaiUploadTypes.ts';

export class CivitaiModelUploadValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CivitaiModelUploadValidationError';
  }
}

export interface CivitaiModelUploadDeps extends CivitaiTrpcClientDeps {
  apiKey?: string;
  allowedModelRoots?: string[];
  mcpDeps?: CivitaiMcpClientDeps;
  /** Override image scan polling cadence (useful for fast deterministic unit tests). */
  scanPollIntervalMs?: number;
  scanMaxAttempts?: number;
}

export interface ValidatedUploadLocalFile {
  resolvedPath: string;
  filename: string;
  fileSize: number;
}

export type SetUploadStepStatusFn = (
  key: CivitaiUploadStepKey,
  status: CivitaiUploadStepState['status'],
  detail: string | null
) => void;

export interface NormalizedUploadRequest {
  mode: 'new_model' | 'new_version';
  localModelId: number;
  existingCivitaiModelId: number | null;
  modelName: string;
  modelType: CivitaiModelType;
  checkpointType: CivitaiCheckpointType | null;
  primaryCategory: string | null;
  availability: CivitaiModelAvailability;
  modelDescription: string | null;
  tags: string[];
  nsfw: boolean;
  poi: boolean;
  minor: boolean;
  sfwOnly: boolean;
  allowNoCredit: boolean;
  allowCommercialUse: CivitaiCommercialUseOption[];
  allowDerivatives: boolean;
  allowDifferentLicense: boolean;
  versionName: string;
  baseModel: string;
  baseModelType: CivitaiBaseModelType | null;
  versionDescription: string | null;
  trainedWords: string[];
  epochs: number | null;
  steps: number | null;
  clipSkip: number | null;
  strengthSettings: CivitaiVersionStrengthSettings | null;
  usageControl: CivitaiUsageControl;
  requireAuth: boolean;
  paidAccessPayload: ReturnType<typeof buildCivitaiPaidAccessPayload>;
  confirmBaseModelAttestation: boolean;
  sampleImageIds: number[];
  samplePostTitle: string | null;
  samplePostDetail: string | null;
  sampleImageUploadMode: CivitaiShareUploadMode;
  publishMode: 'draft' | 'schedule' | 'publish';
  scheduledAt: string | null;
}

const ALLOWED_COMMERCIAL_SET = new Set<string>(CIVITAI_COMMERCIAL_USE_OPTIONS);

function normalizeStringList(items?: string[], maxCount = 30): string[] {
  if (!Array.isArray(items)) return [];
  const seen = new Set<string>();
  const clean: string[] = [];
  for (const raw of items) {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      clean.push(trimmed);
      if (clean.length >= maxCount) break;
    }
  }
  return clean;
}

/**
 * Validates all user-supplied upload fields, resolves the confined local model file,
 * and returns a normalized request payload ready for the 5-step upload pipeline.
 */
export function validateAndNormalizeUploadRequest(
  raw: CivitaiModelUploadRequest,
  deps?: CivitaiModelUploadDeps
): {
  normalized: NormalizedUploadRequest;
  localModelName: string;
  localFile: ValidatedUploadLocalFile;
} {
  const apiKey = (deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  if (!apiKey) {
    throw new CivitaiModelUploadValidationError('CIVITAI_API_KEY is not configured.');
  }

  const mode = raw.mode === 'new_version' ? 'new_version' : 'new_model';
  const localModelId = Number(raw.localModelId);
  if (!Number.isInteger(localModelId) || localModelId <= 0) {
    throw new CivitaiModelUploadValidationError('Select a valid local LoRA to upload.');
  }

  const modelRow = db
    .prepare(
      `SELECT id, name, filename, file_path, download_file_path
       FROM models WHERE id = ?`
    )
    .get(localModelId) as
    | {
        id: number;
        name: string;
        filename: string;
        file_path: string | null;
        download_file_path: string | null;
      }
    | undefined;

  if (!modelRow) {
    throw new CivitaiModelUploadValidationError(`Local model #${localModelId} was not found.`);
  }

  const confined = resolveConfinedLocalModelPath(
    modelRow.file_path,
    modelRow.download_file_path,
    deps?.allowedModelRoots
  );
  if (!confined) {
    throw new CivitaiModelUploadValidationError(
      `Local file for "${modelRow.filename}" could not be found inside configured model folders.`
    );
  }

  const existingCivitaiModelId =
    raw.existingCivitaiModelId !== undefined && raw.existingCivitaiModelId !== null
      ? Number(raw.existingCivitaiModelId)
      : null;
  if (
    mode === 'new_version' &&
    (!existingCivitaiModelId ||
      !Number.isInteger(existingCivitaiModelId) ||
      existingCivitaiModelId <= 0)
  ) {
    throw new CivitaiModelUploadValidationError(
      'Select an existing Civitai model when uploading a new version.'
    );
  }

  const modelName = String(raw.modelName ?? '').trim();
  if (mode === 'new_model' && !modelName) {
    throw new CivitaiModelUploadValidationError('Model name is required.');
  }

  const versionName = String(raw.versionName ?? '').trim();
  if (!versionName) {
    throw new CivitaiModelUploadValidationError('Version name is required (e.g. v1.0).');
  }

  const baseModel = String(raw.baseModel ?? '').trim();
  if (!baseModel) {
    throw new CivitaiModelUploadValidationError('Base model is required.');
  }

  const confirmBaseModelAttestation = Boolean(raw.confirmBaseModelAttestation);
  if (CIVITAI_ATTESTATION_BASE_MODELS.includes(baseModel) && !confirmBaseModelAttestation) {
    throw new CivitaiModelUploadValidationError(
      `Models built on ${baseModel} require confirming training and sharing rights.`
    );
  }

  const publishMode: 'draft' | 'schedule' | 'publish' =
    raw.publishMode === 'schedule' || raw.publishMode === 'publish' ? raw.publishMode : 'draft';

  let scheduledAt: string | null = null;
  if (publishMode === 'schedule') {
    const parsedDate = raw.scheduledAt ? new Date(raw.scheduledAt) : null;
    if (!parsedDate || Number.isNaN(parsedDate.getTime()) || parsedDate.getTime() <= Date.now()) {
      throw new CivitaiModelUploadValidationError(
        'Scheduled release date/time must be in the future.'
      );
    }
    scheduledAt = parsedDate.toISOString();
  }

  const rawImageIds = Array.isArray(raw.sampleImageIds) ? raw.sampleImageIds : [];
  const sampleImageIds: number[] = [];
  const seenImg = new Set<number>();
  for (const idVal of rawImageIds) {
    const id = Number(idVal);
    if (Number.isInteger(id) && id > 0 && !seenImg.has(id)) {
      seenImg.add(id);
      sampleImageIds.push(id);
    }
  }
  if (sampleImageIds.length > CIVITAI_MAX_POST_IMAGES) {
    throw new CivitaiModelUploadValidationError(
      `Civitai posts support at most ${CIVITAI_MAX_POST_IMAGES} sample images (${sampleImageIds.length} selected).`
    );
  }

  const modelType = normalizeCivitaiModelType(raw.modelType);
  const checkpointType =
    modelType === 'Checkpoint' ? normalizeCivitaiCheckpointType(raw.checkpointType) : null;
  const primaryCategory = String(raw.primaryCategory ?? '').trim().toLowerCase() || null;
  const availability = normalizeCivitaiAvailability(raw.availability);
  const baseModelType = normalizeCivitaiBaseModelType(raw.baseModelType);
  const usageControl = normalizeCivitaiUsageControl(raw.usageControl);
  const requireAuth = raw.requireAuth !== undefined ? Boolean(raw.requireAuth) : true;

  // Civitai enforces that Private models must be SFW-only
  const sfwOnly = availability === 'Private' ? true : Boolean(raw.sfwOnly);
  const nsfw = sfwOnly ? false : Boolean(raw.nsfw);

  const commercialUseRaw: CivitaiCommercialUseOption[] = Array.isArray(raw.allowCommercialUse)
    ? raw.allowCommercialUse.filter((v): v is CivitaiCommercialUseOption =>
        ALLOWED_COMMERCIAL_SET.has(String(v))
      )
    : ['Image', 'RentCivit'];
  const allowCommercialUse: CivitaiCommercialUseOption[] =
    commercialUseRaw.length > 0 ? commercialUseRaw : ['None'];

  const parsedEpochs = parseOptionalEpochs(raw.epochs);
  const parsedSteps =
    raw.steps !== undefined &&
    raw.steps !== null &&
    Number.isFinite(Number(raw.steps)) &&
    Number(raw.steps) > 0
      ? Math.round(Number(raw.steps))
      : null;
  const parsedClipSkip =
    raw.clipSkip !== undefined && raw.clipSkip !== null && Number.isFinite(Number(raw.clipSkip))
      ? Math.max(1, Math.min(12, Math.round(Number(raw.clipSkip))))
      : null;

  const throwValidation = (msg: string): never => {
    throw new CivitaiModelUploadValidationError(msg);
  };
  const strengthSettings = normalizeStrengthSettings(raw.strengthSettings, throwValidation);
  const paidAccessPayload = buildCivitaiPaidAccessPayload(
    raw.earlyAccess,
    usageControl,
    throwValidation
  );

  return {
    normalized: {
      mode,
      localModelId,
      existingCivitaiModelId,
      modelName: modelName || modelRow.name,
      modelType,
      checkpointType,
      primaryCategory,
      availability,
      modelDescription:
        sanitizeArticleHtml(raw.modelDescription, { allowTrustedEmbedIframes: false }) || null,
      tags: normalizeStringList(raw.tags, 20),
      nsfw,
      poi: Boolean(raw.poi),
      minor: Boolean(raw.minor),
      sfwOnly,
      allowNoCredit: raw.allowNoCredit !== undefined ? Boolean(raw.allowNoCredit) : true,
      allowCommercialUse,
      allowDerivatives: raw.allowDerivatives !== undefined ? Boolean(raw.allowDerivatives) : true,
      allowDifferentLicense:
        raw.allowDifferentLicense !== undefined ? Boolean(raw.allowDifferentLicense) : true,
      versionName,
      baseModel,
      baseModelType,
      versionDescription: raw.versionDescription?.trim() || null,
      trainedWords: normalizeStringList(raw.trainedWords, 30),
      epochs: parsedEpochs,
      steps: parsedSteps,
      clipSkip: parsedClipSkip,
      strengthSettings,
      usageControl,
      requireAuth,
      paidAccessPayload,
      confirmBaseModelAttestation,
      sampleImageIds,
      samplePostTitle: raw.samplePostTitle?.trim() || null,
      samplePostDetail: raw.samplePostDetail?.trim() || null,
      sampleImageUploadMode:
        raw.sampleImageUploadMode === 'jpeg_exif' ? 'jpeg_exif' : 'original_png',
      publishMode,
      scheduledAt,
    },
    localModelName: modelRow.name,
    localFile: {
      resolvedPath: confined.resolvedPath,
      filename: path.basename(modelRow.filename || confined.resolvedPath),
      fileSize: confined.fileSize,
    },
  };
}
