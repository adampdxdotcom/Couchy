import type { CivitaiShareUploadMode } from '../../../shared/apiTypes.ts';
import type {
  CivitaiEarlyAccessConfig,
  CivitaiLocalLoraUploadCandidate,
  CivitaiModelEditDetailsResponse,
  CivitaiModelPublishMode,
  CivitaiModelUploadContextResponse,
  CivitaiModelUploadMode,
  CivitaiModelUploadRequest,
  CivitaiModelUpdateRequest,
  CivitaiVersionStrengthSettings,
} from '../../../shared/civitaiUploadTypes.ts';
import type { CivitaiUploadFormFieldsState } from './CivitaiModelDetailsFields.tsx';
import {
  deriveDefaultModelName,
  deriveDefaultVersionName,
  localDateTimeToIso,
  parseCommaList,
} from './civitaiUploadHelpers.ts';

export interface EditSaveSuccessState {
  message: string;
  modelUrl: string;
  postUrl: string | null;
  warnings: string[];
}

export const INITIAL_FORM_FIELDS: CivitaiUploadFormFieldsState = {
  existingCivitaiModelId: '',
  modelName: '',
  modelType: 'LORA',
  checkpointType: '',
  primaryCategory: '',
  availability: 'Public',
  modelDescription: '',
  tagsText: '',
  nsfw: false,
  sfwOnly: false,
  poi: false,
  minor: false,
  allowNoCredit: true,
  allowCommercialUse: ['Image', 'RentCivit'],
  allowDerivatives: true,
  allowDifferentLicense: true,
  versionName: 'v1.0',
  baseModel: 'Krea 2',
  baseModelType: '',
  versionDescription: '',
  trainedWordsText: '',
  epochsText: '',
  stepsText: '',
  clipSkipText: '',
  strengthText: '',
  minStrengthText: '',
  maxStrengthText: '',
  usageControl: 'Download',
  requireAuth: true,
  earlyAccessEnabled: false,
  earlyAccessDaysText: '7',
  earlyAccessDownloadPriceText: '500',
  earlyAccessGenMode: 'free',
  earlyAccessGenPriceText: '',
  earlyAccessTrialLimitText: '',
  earlyAccessAcceptsBlueBuzz: true,
  earlyAccessRightsAffirmed: false,
  confirmBaseModelAttestation: false,
};

function parseOptionalNumber(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

/** Parses and validates optional recommended/min/max LoRA strength inputs. */
export function buildStrengthSettingsFromForm(
  form: CivitaiUploadFormFieldsState
): { settings: CivitaiVersionStrengthSettings | null; error: string | null } {
  const strength = parseOptionalNumber(form.strengthText);
  const minStrength = parseOptionalNumber(form.minStrengthText);
  const maxStrength = parseOptionalNumber(form.maxStrengthText);
  if (minStrength !== null && maxStrength !== null && minStrength > maxStrength) {
    return { settings: null, error: 'Min recommended strength cannot exceed max strength.' };
  }
  if (strength === null && minStrength === null && maxStrength === null) {
    return { settings: null, error: null };
  }
  return {
    settings: {
      ...(strength !== null ? { strength } : {}),
      ...(minStrength !== null ? { minStrength } : {}),
      ...(maxStrength !== null ? { maxStrength } : {}),
    },
    error: null,
  };
}

/** Parses and validates Civitai Early Access monetization fields when enabled. */
export function buildEarlyAccessFromForm(
  form: CivitaiUploadFormFieldsState
): { config: CivitaiEarlyAccessConfig | null; error: string | null } {
  if (!form.earlyAccessEnabled) return { config: null, error: null };
  const timeframeDays = parseOptionalNumber(form.earlyAccessDaysText);
  if (timeframeDays === null || timeframeDays < 1 || timeframeDays > 30) {
    return { config: null, error: 'Early Access duration must be between 1 and 30 days.' };
  }
  const downloadPrice = parseOptionalNumber(form.earlyAccessDownloadPriceText);
  if (form.usageControl === 'Download' && (downloadPrice === null || downloadPrice < 100)) {
    return { config: null, error: 'Early Access download price must be at least 100 Buzz.' };
  }
  const generationPrice = parseOptionalNumber(form.earlyAccessGenPriceText);
  if (form.earlyAccessGenMode === 'paid') {
    if (generationPrice !== null && generationPrice < 50) {
      return { config: null, error: 'Early Access generation price must be at least 50 Buzz.' };
    }
    if (form.usageControl === 'Generation' && generationPrice === null) {
      return {
        config: null,
        error: 'Enter an Early Access generation price (at least 50 Buzz) for generation-only versions.',
      };
    }
  }
  if (!form.earlyAccessRightsAffirmed) {
    return {
      config: null,
      error: 'Confirm the monetization rights affirmation to enable Early Access.',
    };
  }
  const trialLimit = parseOptionalNumber(form.earlyAccessTrialLimitText);
  return {
    config: {
      enabled: true,
      timeframeDays: Math.round(timeframeDays),
      downloadPrice:
        form.usageControl === 'Download' && downloadPrice !== null
          ? Math.round(downloadPrice)
          : null,
      generationMode: form.earlyAccessGenMode,
      generationPrice:
        form.earlyAccessGenMode === 'paid' && generationPrice !== null
          ? Math.round(generationPrice)
          : null,
      trialLimit:
        form.earlyAccessGenMode === 'paid' && trialLimit !== null
          ? Math.max(0, Math.round(trialLimit))
          : null,
      acceptsBlueBuzz: form.earlyAccessAcceptsBlueBuzz,
      rightsAffirmed: true,
    },
    error: null,
  };
}

/** Treats TipTap's empty paragraph markup (<p></p>, <p><br></p>) as empty text. */
export function normalizeRichTextHtml(html: string): string {
  const trimmed = html.trim();
  if (!trimmed) return '';
  const stripped = trimmed.replace(/<p>(?:\s|<br\s*\/?>|&nbsp;)*<\/p>/gi, '').trim();
  return stripped ? trimmed : '';
}

/** Builds a form update from a newly picked local LoRA while leaving the Model Post empty. */
export function buildFormFromLocalLora(
  prev: CivitaiUploadFormFieldsState,
  lora: CivitaiLocalLoraUploadCandidate,
  context: CivitaiModelUploadContextResponse | null
): CivitaiUploadFormFieldsState {
  const supportedBases = context?.baseModels ?? ['Krea 2'];
  const matchedBase =
    lora.baseModel && supportedBases.includes(lora.baseModel)
      ? lora.baseModel
      : supportedBases[0] || 'Krea 2';

  const knownCatNames = new Set(
    (context?.modelCategories ?? []).map((c) => c.name.toLowerCase())
  );
  const rawCat = lora.loraCategory?.trim().toLowerCase() ?? '';
  const inferredCategory = lora.linkedCharacter
    ? 'character'
    : rawCat && knownCatNames.has(rawCat)
    ? rawCat
    : '';

  const tags: string[] = [];
  if (rawCat && rawCat !== inferredCategory) tags.push(rawCat);

  return {
    ...prev,
    existingCivitaiModelId:
      lora.isOwnCivitaiUpload && lora.civitaiId
        ? String(lora.civitaiId)
        : prev.existingCivitaiModelId,
    modelName: deriveDefaultModelName(lora),
    primaryCategory: inferredCategory || prev.primaryCategory,
    modelDescription: '',
    tagsText: Array.from(new Set(tags)).join(', '),
    versionName: deriveDefaultVersionName(lora),
    baseModel: matchedBase,
    trainedWordsText: lora.triggerWords.join(', '),
    strengthText:
      lora.recommendedWeight !== null && Number.isFinite(lora.recommendedWeight)
        ? String(lora.recommendedWeight)
        : '',
    confirmBaseModelAttestation: false,
  };
}

/** Hydrates all uploader form fields from fetched Civitai edit details. */
export function buildFormFromEditDetails(
  details: CivitaiModelEditDetailsResponse,
  fallbackBaseModel: string
): CivitaiUploadFormFieldsState {
  const ver =
    details.versions.find((v) => v.id === details.selectedVersionId) ??
    details.versions[0] ??
    null;
  const ea = ver?.earlyAccess ?? null;

  return {
    existingCivitaiModelId: String(details.civitaiModelId),
    modelName: details.name,
    modelType: details.type,
    checkpointType: details.checkpointType ?? '',
    primaryCategory: details.primaryCategory ?? '',
    availability: details.availability ?? 'Public',
    modelDescription: details.description,
    tagsText: details.tags.join(', '),
    nsfw: details.nsfw,
    sfwOnly: details.nsfw ? false : details.sfwOnly,
    poi: details.nsfw ? false : details.poi,
    minor: details.nsfw ? false : details.minor,
    allowNoCredit: details.allowNoCredit,
    allowCommercialUse: details.allowCommercialUse,
    allowDerivatives: details.allowDerivatives,
    allowDifferentLicense: details.allowDifferentLicense,
    versionName: ver?.name ?? 'v1.0',
    baseModel: ver?.baseModel ?? fallbackBaseModel,
    baseModelType: ver?.baseModelType ?? '',
    versionDescription: ver?.description ?? '',
    trainedWordsText: (ver?.trainedWords ?? []).join(', '),
    epochsText: ver?.epochs !== null && ver?.epochs !== undefined ? String(ver.epochs) : '',
    stepsText: ver?.steps !== null && ver?.steps !== undefined ? String(ver.steps) : '',
    clipSkipText: ver?.clipSkip !== null && ver?.clipSkip !== undefined ? String(ver.clipSkip) : '',
    strengthText:
      ver?.strengthSettings?.strength !== null && ver?.strengthSettings?.strength !== undefined
        ? String(ver.strengthSettings.strength)
        : '',
    minStrengthText:
      ver?.strengthSettings?.minStrength !== null && ver?.strengthSettings?.minStrength !== undefined
        ? String(ver.strengthSettings.minStrength)
        : '',
    maxStrengthText:
      ver?.strengthSettings?.maxStrength !== null && ver?.strengthSettings?.maxStrength !== undefined
        ? String(ver.strengthSettings.maxStrength)
        : '',
    usageControl: ver?.usageControl ?? 'Download',
    requireAuth: ver?.requireAuth ?? true,
    earlyAccessEnabled: Boolean(ea?.enabled),
    earlyAccessDaysText: ea ? String(ea.timeframeDays) : '7',
    earlyAccessDownloadPriceText:
      ea?.downloadPrice !== null && ea?.downloadPrice !== undefined
        ? String(ea.downloadPrice)
        : '500',
    earlyAccessGenMode: ea?.generationMode ?? 'free',
    earlyAccessGenPriceText:
      ea?.generationPrice !== null && ea?.generationPrice !== undefined
        ? String(ea.generationPrice)
        : '',
    earlyAccessTrialLimitText:
      ea?.trialLimit !== null && ea?.trialLimit !== undefined ? String(ea.trialLimit) : '',
    earlyAccessAcceptsBlueBuzz: ea?.acceptsBlueBuzz ?? true,
    earlyAccessRightsAffirmed: Boolean(ea?.rightsAffirmed),
    confirmBaseModelAttestation: false,
  };
}

export interface BuiltEditSubmission {
  payload: Omit<CivitaiModelUpdateRequest, 'civitaiModelId'>;
  savedModelDescription: string;
  shouldSyncPostTitle: boolean;
}

/** Validates edit-existing inputs and builds the update request payload. */
export function validateAndBuildEditSubmission(args: {
  form: CivitaiUploadFormFieldsState;
  editDetails: CivitaiModelEditDetailsResponse | null;
  editModelId: number | null;
  editVersionId: number | null;
  descriptionPreservedBlocks: Record<string, string>;
  sampleImageIds: number[];
  sampleImageUploadMode: CivitaiShareUploadMode;
  attestationRequiredBaseModels: string[];
}): { data: BuiltEditSubmission | null; error: string | null } {
  const {
    form,
    editDetails,
    editModelId,
    editVersionId,
    descriptionPreservedBlocks,
    sampleImageIds,
    sampleImageUploadMode,
    attestationRequiredBaseModels,
  } = args;

  if (!editDetails || !editModelId || !editVersionId) {
    return { data: null, error: 'Select an existing Civitai model and version to edit.' };
  }
  if (!form.modelName.trim()) {
    return { data: null, error: 'Enter a model name.' };
  }
  if (!form.versionName.trim()) {
    return { data: null, error: 'Enter a version name.' };
  }
  const needsAttestation = attestationRequiredBaseModels.includes(form.baseModel);
  if (needsAttestation && !form.confirmBaseModelAttestation) {
    return {
      data: null,
      error: `Confirm the ${form.baseModel} training-rights attestation to continue.`,
    };
  }

  const strengthCheck = buildStrengthSettingsFromForm(form);
  if (strengthCheck.error) return { data: null, error: strengthCheck.error };
  const eaCheck = buildEarlyAccessFromForm(form);
  if (eaCheck.error) return { data: null, error: eaCheck.error };

  const epochsNum = parseOptionalNumber(form.epochsText);
  const stepsNum = parseOptionalNumber(form.stepsText);
  const clipSkipNum = parseOptionalNumber(form.clipSkipText);
  const trimmedModelName = form.modelName.trim();
  const initialPostTitle = (editDetails.post?.title ?? '').trim();
  const shouldSyncPostTitle = Boolean(editDetails.post) && trimmedModelName !== initialPostTitle;
  const savedModelDescription = normalizeRichTextHtml(form.modelDescription);
  const selectedEditVersion = editDetails.versions.find((v) => v.id === editVersionId) ?? null;

  return {
    error: null,
    data: {
      savedModelDescription,
      shouldSyncPostTitle,
      payload: {
        civitaiVersionId: editVersionId,
        civitaiPostId: editDetails.post?.id ?? null,
        modelName: trimmedModelName,
        modelType: form.modelType,
        checkpointType: form.modelType === 'Checkpoint' ? form.checkpointType || null : null,
        primaryCategory: form.primaryCategory || null,
        availability: form.availability,
        uploadType: editDetails.uploadType,
        modelStatus: editDetails.status,
        modelDescription: savedModelDescription,
        descriptionPreservedBlocks,
        tags: parseCommaList(form.tagsText),
        nsfw: form.nsfw,
        sfwOnly: form.nsfw ? false : form.sfwOnly,
        poi: form.nsfw ? false : form.poi,
        minor: form.nsfw ? false : form.minor,
        allowNoCredit: form.allowNoCredit,
        allowCommercialUse: form.allowCommercialUse,
        allowDerivatives: form.allowDerivatives,
        allowDifferentLicense: form.allowDifferentLicense,
        versionName: form.versionName.trim(),
        versionStatus: selectedEditVersion?.status,
        baseModel: form.baseModel,
        baseModelType: form.baseModelType || null,
        versionDescription: form.versionDescription.trim() || '',
        trainedWords: parseCommaList(form.trainedWordsText),
        epochs: epochsNum !== null ? Math.round(epochsNum) : null,
        steps: stepsNum !== null ? Math.round(stepsNum) : null,
        clipSkip: clipSkipNum !== null ? Math.round(clipSkipNum) : null,
        strengthSettings: strengthCheck.settings,
        rawSettings: selectedEditVersion?.rawSettings ?? null,
        usageControl: form.usageControl,
        requireAuth: form.requireAuth,
        earlyAccess: eaCheck.config,
        confirmBaseModelAttestation: needsAttestation ? form.confirmBaseModelAttestation : undefined,
        samplePostTitle: shouldSyncPostTitle ? trimmedModelName : undefined,
        addSampleImageIds: sampleImageIds,
        sampleImageUploadMode,
      },
    },
  };
}

/** Merges freshly saved edits into local editDetails to avoid stale Civitai cache overwrites. */
export function applySavedEditToDetails(
  prev: CivitaiModelEditDetailsResponse,
  editVersionId: number,
  submission: BuiltEditSubmission
): CivitaiModelEditDetailsResponse {
  const { payload, savedModelDescription, shouldSyncPostTitle } = submission;
  return {
    ...prev,
    name: payload.modelName,
    type: payload.modelType,
    checkpointType: payload.checkpointType ?? null,
    primaryCategory: payload.primaryCategory ?? '',
    availability: payload.availability ?? prev.availability,
    description: savedModelDescription,
    tags: payload.tags ?? prev.tags,
    nsfw: payload.nsfw ?? prev.nsfw,
    sfwOnly: payload.sfwOnly ?? prev.sfwOnly,
    poi: payload.poi ?? prev.poi,
    minor: payload.minor ?? prev.minor,
    allowNoCredit: payload.allowNoCredit ?? prev.allowNoCredit,
    allowCommercialUse: payload.allowCommercialUse ?? prev.allowCommercialUse,
    allowDerivatives: payload.allowDerivatives ?? prev.allowDerivatives,
    allowDifferentLicense: payload.allowDifferentLicense ?? prev.allowDifferentLicense,
    versions: prev.versions.map((v) =>
      v.id === editVersionId
        ? {
            ...v,
            name: payload.versionName,
            baseModel: payload.baseModel,
            baseModelType: payload.baseModelType ?? null,
            description: payload.versionDescription ?? '',
            trainedWords: payload.trainedWords ?? v.trainedWords,
            epochs: payload.epochs ?? null,
            steps: payload.steps ?? null,
            clipSkip: payload.clipSkip ?? null,
            strengthSettings: payload.strengthSettings ?? {},
            usageControl: payload.usageControl ?? v.usageControl,
            requireAuth: payload.requireAuth ?? v.requireAuth,
            earlyAccess: payload.earlyAccess ?? null,
          }
        : v
    ),
    post: prev.post
      ? {
          ...prev.post,
          title: shouldSyncPostTitle ? payload.modelName : prev.post.title,
        }
      : prev.post,
  };
}

/** Validates new_model / new_version inputs and builds the upload job payload. */
export function validateAndBuildUploadPayload(args: {
  uploadMode: Exclude<CivitaiModelUploadMode, 'edit_existing'>;
  selectedLora: CivitaiLocalLoraUploadCandidate | null;
  form: CivitaiUploadFormFieldsState;
  sampleImageIds: number[];
  sampleImageUploadMode: CivitaiShareUploadMode;
  publishMode: CivitaiModelPublishMode;
  scheduleLocalValue: string;
  attestationRequiredBaseModels: string[];
}): { payload: CivitaiModelUploadRequest | null; error: string | null } {
  const {
    uploadMode,
    selectedLora,
    form,
    sampleImageIds,
    sampleImageUploadMode,
    publishMode,
    scheduleLocalValue,
    attestationRequiredBaseModels,
  } = args;

  if (!selectedLora) {
    return { payload: null, error: 'Select a local LoRA file to upload.' };
  }
  if (!selectedLora.hasLocalFile) {
    return { payload: null, error: 'The selected LoRA file was not found on disk.' };
  }
  if (uploadMode === 'new_model' && !form.modelName.trim()) {
    return { payload: null, error: 'Enter a model name.' };
  }
  if (uploadMode === 'new_version' && !Number(form.existingCivitaiModelId)) {
    return {
      payload: null,
      error: 'Select an existing Civitai model (or enter its numeric Model ID).',
    };
  }
  if (!form.versionName.trim()) {
    return { payload: null, error: 'Enter a version name (e.g. v1.0).' };
  }

  const needsAttestation = attestationRequiredBaseModels.includes(form.baseModel);
  if (needsAttestation && !form.confirmBaseModelAttestation) {
    return {
      payload: null,
      error: `Confirm the ${form.baseModel} training-rights attestation to continue.`,
    };
  }

  let scheduledIso: string | null = null;
  if (publishMode === 'schedule') {
    scheduledIso = localDateTimeToIso(scheduleLocalValue);
    if (!scheduledIso || new Date(scheduledIso).getTime() <= Date.now()) {
      return {
        payload: null,
        error: 'Choose a future date and time for a scheduled release.',
      };
    }
  }

  const strengthCheck = buildStrengthSettingsFromForm(form);
  if (strengthCheck.error) return { payload: null, error: strengthCheck.error };
  const eaCheck = buildEarlyAccessFromForm(form);
  if (eaCheck.error) return { payload: null, error: eaCheck.error };

  const epochsNum = parseOptionalNumber(form.epochsText);
  const stepsNum = parseOptionalNumber(form.stepsText);
  const clipSkipNum = parseOptionalNumber(form.clipSkipText);
  const isNewModel = uploadMode === 'new_model';

  return {
    error: null,
    payload: {
      mode: uploadMode,
      localModelId: selectedLora.modelId,
      existingCivitaiModelId:
        uploadMode === 'new_version' ? Number(form.existingCivitaiModelId) : null,
      modelName: isNewModel ? form.modelName.trim() : undefined,
      modelType: isNewModel ? form.modelType : undefined,
      checkpointType:
        isNewModel && form.modelType === 'Checkpoint' ? form.checkpointType || null : undefined,
      primaryCategory: isNewModel ? form.primaryCategory || null : undefined,
      availability: isNewModel ? form.availability : undefined,
      modelDescription: isNewModel ? normalizeRichTextHtml(form.modelDescription) || null : undefined,
      tags: isNewModel ? parseCommaList(form.tagsText) : undefined,
      nsfw: isNewModel ? form.nsfw : undefined,
      sfwOnly: isNewModel ? (form.nsfw ? false : form.sfwOnly) : undefined,
      poi: isNewModel ? (form.nsfw ? false : form.poi) : undefined,
      minor: isNewModel ? (form.nsfw ? false : form.minor) : undefined,
      allowNoCredit: isNewModel ? form.allowNoCredit : undefined,
      allowCommercialUse: isNewModel ? form.allowCommercialUse : undefined,
      allowDerivatives: isNewModel ? form.allowDerivatives : undefined,
      allowDifferentLicense: isNewModel ? form.allowDifferentLicense : undefined,
      versionName: form.versionName.trim(),
      baseModel: form.baseModel,
      baseModelType: form.baseModelType || null,
      versionDescription: form.versionDescription.trim() || null,
      trainedWords: parseCommaList(form.trainedWordsText),
      epochs: epochsNum !== null ? Math.round(epochsNum) : null,
      steps: stepsNum !== null ? Math.round(stepsNum) : null,
      clipSkip: clipSkipNum !== null ? Math.round(clipSkipNum) : null,
      strengthSettings: strengthCheck.settings,
      usageControl: form.usageControl,
      requireAuth: form.requireAuth,
      earlyAccess: eaCheck.config,
      confirmBaseModelAttestation: needsAttestation ? form.confirmBaseModelAttestation : undefined,
      sampleImageIds,
      samplePostTitle: isNewModel ? form.modelName.trim() || null : null,
      sampleImageUploadMode,
      publishMode,
      scheduledAt: scheduledIso,
    },
  };
}
