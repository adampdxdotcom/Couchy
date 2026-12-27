import fs from 'fs';
import path from 'path';
import { db } from '../../../db.ts';
import { appConfig } from '../../../config.ts';
import { CivitaiTrpcClient, type CivitaiTrpcClientDeps } from '../core/civitaiTrpcClient.ts';
import { listMyCivitaiUploads } from '../models/civitaiCreatorModelsService.ts';
import { clearCivitaiUserProfileCache } from '../profile/civitaiUserProfileService.ts';
import { recordCivitaiModelStatusChange } from '../sharing/civitaiAutoShareService.ts';
import {
  lookupLocalModelScheduleMeta,
  markCivitaiScheduledEventPublished,
  recordCivitaiScheduledEvent,
} from '../schedule/civitaiScheduleHistoryService.ts';
import type {
  CivitaiCommercialUseOption,
  CivitaiDraftModelItem,
  CivitaiDraftModelVersionSummary,
  CivitaiLocalLoraUploadCandidate,
  CivitaiModelUploadContextResponse,
  CivitaiPublishActionRequest,
} from '../../../../shared/civitaiUploadTypes.ts';

import {
  CIVITAI_ATTESTATION_BASE_MODELS,
  CIVITAI_COMMERCIAL_USE_OPTIONS,
  CIVITAI_UPLOAD_BASE_MODELS,
  getLiveCivitaiUploadOptions,
} from '../models/civitaiModelOptions.ts';

export {
  CIVITAI_ATTESTATION_BASE_MODELS,
  CIVITAI_COMMERCIAL_USE_OPTIONS,
  CIVITAI_UPLOAD_BASE_MODELS,
};

export interface CivitaiDraftsServiceDeps extends CivitaiTrpcClientDeps {
  apiKey?: string;
  allowedModelRoots?: string[];
  listExistingModelsFn?: () => Promise<CivitaiModelUploadContextResponse['existingModels']>;
}

/**
 * Resolves a local model file path from SQLite and strictly confines it within
 * configured Couchy model directories to prevent arbitrary filesystem reads.
 */
export function resolveConfinedLocalModelPath(
  filePath: string | null | undefined,
  downloadFilePath: string | null | undefined,
  explicitRoots?: string[]
): { resolvedPath: string; fileSize: number } | null {
  const rawRoots = explicitRoots ?? [
    appConfig.comfyuiModelsDir,
    appConfig.localModelsDir,
    appConfig.downloadsDir,
  ];
  const allowedRoots = rawRoots
    .map((r) => (typeof r === 'string' && r.trim() ? path.resolve(r.trim()) : ''))
    .filter(Boolean);

  const candidates = [filePath, downloadFilePath]
    .map((p) => (typeof p === 'string' && p.trim() ? path.resolve(p.trim()) : ''))
    .filter(Boolean);

  for (const candidate of candidates) {
    const insideAllowedRoot = allowedRoots.some(
      (root) => candidate === root || candidate.startsWith(root + path.sep)
    );
    if (!insideAllowedRoot) continue;
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile() && stat.size > 0) {
        return { resolvedPath: candidate, fileSize: stat.size };
      }
    } catch {
      // Try next candidate path
    }
  }
  return null;
}

function splitTriggerWords(raw: string | null | undefined): string[] {
  if (!raw || typeof raw !== 'string') return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(/[\n,]+/)) {
    const clean = part.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      result.push(clean);
    }
  }
  return result;
}

function toIsoOrNull(val: unknown): string | null {
  if (!val) return null;
  const d = val instanceof Date ? val : new Date(String(val));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Lists the authenticated user's Civitai Draft models, Scheduled models,
 * and Published models with Scheduled/Draft versions via `model.getMyDraftModels`.
 */
export async function listCivitaiDraftAndScheduledModels(
  deps?: CivitaiDraftsServiceDeps
): Promise<{ hasCivitaiKey: boolean; items: CivitaiDraftModelItem[] }> {
  const apiKey = (deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  if (!apiKey) {
    return { hasCivitaiKey: false, items: [] };
  }

  const client = new CivitaiTrpcClient(apiKey, deps);
  const raw = await client.query<{ items?: any[] }>('model.getMyDraftModels', {
    page: 1,
    limit: 50,
  });
  const rows = Array.isArray(raw?.items) ? raw.items : Array.isArray(raw) ? raw : [];

  const items: CivitaiDraftModelItem[] = [];
  for (const row of rows) {
    const id = Number(row?.id);
    if (!Number.isInteger(id) || id <= 0) continue;

    const rawVersions = Array.isArray(row?.modelVersions) ? row.modelVersions : [];
    const versions: CivitaiDraftModelVersionSummary[] = rawVersions
      .map((v: any) => {
        const vid = Number(v?.id);
        if (!Number.isInteger(vid) || vid <= 0) return null;
        const filesCount =
          typeof v?._count?.files === 'number'
            ? v._count.files
            : Array.isArray(v?.files)
            ? v.files.length
            : 0;
        return {
          id: vid,
          name: typeof v?.name === 'string' && v.name.trim() ? v.name.trim() : `v${vid}`,
          baseModel: typeof v?.baseModel === 'string' && v.baseModel.trim() ? v.baseModel.trim() : null,
          status: typeof v?.status === 'string' && v.status.trim() ? v.status.trim() : 'Draft',
          publishedAt: toIsoOrNull(v?.publishedAt),
          fileCount: filesCount,
          hasFiles: filesCount > 0 || Boolean(v?.hasFiles),
        };
      })
      .filter((v: CivitaiDraftModelVersionSummary | null): v is CivitaiDraftModelVersionSummary => v !== null);

    // Civitai's `model.getMyDraftModels` selects `publishedAt` on `modelVersions`, not on the top-level model row.
    const scheduledVersionDates = versions
      .filter((v) => v.status.toLowerCase() === 'scheduled' && v.publishedAt)
      .map((v) => v.publishedAt as string)
      .sort((a, b) => new Date(a).getTime() - new Date(b).getTime());
    const derivedModelPublishedAt =
      toIsoOrNull(row?.publishedAt) ??
      scheduledVersionDates[0] ??
      versions.find((v) => Boolean(v.publishedAt))?.publishedAt ??
      null;

    items.push({
      id,
      name: typeof row?.name === 'string' && row.name.trim() ? row.name.trim() : `Model #${id}`,
      type: typeof row?.type === 'string' && row.type.trim() ? row.type.trim() : 'LORA',
      status: typeof row?.status === 'string' && row.status.trim() ? row.status.trim() : 'Draft',
      nsfw: Boolean(row?.nsfw),
      createdAt: toIsoOrNull(row?.createdAt),
      updatedAt: toIsoOrNull(row?.updatedAt),
      publishedAt: derivedModelPublishedAt,
      url: `https://civitai.com/models/${id}`,
      wizardUrl: `https://civitai.com/models/${id}/wizard`,
      versions,
    });
  }

  return { hasCivitaiKey: true, items };
}

/**
 * Returns local LoRA candidates (enriched with linked character portrait & trigger words),
 * existing own Civitai models for adding new versions, and supported upload options.
 */
export async function getCivitaiModelUploadContext(
  deps?: CivitaiDraftsServiceDeps
): Promise<CivitaiModelUploadContextResponse> {
  const apiKey = (deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  const hasCivitaiKey = Boolean(apiKey);

  const loraRows = db
    .prepare(
      `SELECT
         m.id, m.name, m.nickname, m.filename, m.lora_category, m.file_path,
         m.download_file_path, m.download_url, m.file_size, m.base_model, m.trigger_word,
         m.recommended_weight, m.default_model_strength, m.civitai_id,
         m.civitai_version_id, m.civitai_url, m.civitai_creator_username,
         COALESCE(m.is_own_civitai_upload, 0) AS is_own_civitai_upload
       FROM models m
       WHERE LOWER(COALESCE(m.model_type, '')) = 'lora'
         AND COALESCE(m.is_hidden, 0) = 0
       ORDER BY COALESCE(m.is_own_civitai_upload, 0) ASC, LOWER(COALESCE(m.nickname, m.name)) ASC`
    )
    .all() as Array<{
    id: number;
    name: string;
    nickname: string | null;
    filename: string;
    lora_category: string | null;
    file_path: string | null;
    download_file_path: string | null;
    download_url: string | null;
    file_size: number | null;
    base_model: string | null;
    trigger_word: string | null;
    recommended_weight: number | null;
    default_model_strength: number | null;
    civitai_id: string | null;
    civitai_version_id: string | null;
    civitai_url: string | null;
    civitai_creator_username: string | null;
    is_own_civitai_upload: number;
  }>;

  const charLinks = db
    .prepare(
      `SELECT
         cl.model_id, cl.lora_name, cl.trigger_word AS link_trigger_word,
         c.id AS character_id, c.name AS character_name,
         c.portrait_image_id, COALESCE(c.allow_civitai_share, 0) AS allow_civitai_share,
         c.description AS character_description
       FROM character_loras cl
       JOIN characters c ON c.id = cl.character_id
       ORDER BY COALESCE(c.allow_civitai_share, 0) DESC, cl.id ASC`
    )
    .all() as Array<{
    model_id: number | null;
    lora_name: string;
    link_trigger_word: string | null;
    character_id: number;
    character_name: string;
    portrait_image_id: number | null;
    allow_civitai_share: number;
    character_description: string | null;
  }>;

  const linkByModelId = new Map<number, (typeof charLinks)[number]>();
  const linkByFilename = new Map<string, (typeof charLinks)[number]>();
  for (const link of charLinks) {
    if (link.model_id && !linkByModelId.has(link.model_id)) {
      linkByModelId.set(link.model_id, link);
    }
    const baseKey = path.basename(link.lora_name || '').toLowerCase();
    if (baseKey && !linkByFilename.has(baseKey)) {
      linkByFilename.set(baseKey, link);
    }
  }

  // Exclude third-party Civitai models downloaded from other creators; only retain
  // unuploaded local LoRAs and LoRAs associated with the user's own Civitai account.
  const eligibleLoraRows = loraRows.filter((row) => {
    const isOwnUpload = Boolean(row.is_own_civitai_upload);
    if (isOwnUpload) return true;
    const hasCivitaiDownloadUrl =
      typeof row.download_url === 'string' && /civitai\.(com|red)/i.test(row.download_url);
    const hasCivitaiAssociation = Boolean(
      (row.civitai_id && row.civitai_id.trim()) ||
        (row.civitai_version_id && row.civitai_version_id.trim()) ||
        (row.civitai_url && row.civitai_url.trim()) ||
        (row.civitai_creator_username && row.civitai_creator_username.trim()) ||
        hasCivitaiDownloadUrl
    );
    return !hasCivitaiAssociation;
  });

  const localLoras: CivitaiLocalLoraUploadCandidate[] = eligibleLoraRows.map((row) => {
    const fileInfo = resolveConfinedLocalModelPath(
      row.file_path,
      row.download_file_path,
      deps?.allowedModelRoots
    );
    const charLink =
      linkByModelId.get(row.id) ??
      linkByFilename.get(path.basename(row.filename || '').toLowerCase()) ??
      null;

    const triggerWords = Array.from(
      new Set([
        ...splitTriggerWords(row.trigger_word),
        ...splitTriggerWords(charLink?.link_trigger_word),
      ])
    );

    return {
      modelId: row.id,
      name: row.name,
      nickname: row.nickname || null,
      filename: row.filename,
      loraCategory: row.lora_category || null,
      fileSize: fileInfo?.fileSize ?? (row.file_size ? Number(row.file_size) : null),
      hasLocalFile: Boolean(fileInfo),
      baseModel: row.base_model || null,
      triggerWords,
      recommendedWeight:
        row.recommended_weight !== null && row.recommended_weight !== undefined
          ? Number(row.recommended_weight)
          : row.default_model_strength !== null && row.default_model_strength !== undefined
          ? Number(row.default_model_strength)
          : null,
      civitaiId: row.civitai_id || null,
      civitaiVersionId: row.civitai_version_id || null,
      civitaiUrl: row.civitai_url || null,
      isOwnCivitaiUpload: Boolean(row.is_own_civitai_upload),
      linkedCharacter: charLink
        ? {
            id: charLink.character_id,
            name: charLink.character_name,
            portraitImageId: charLink.portrait_image_id ?? null,
            allowCivitaiShare: Boolean(charLink.allow_civitai_share),
            description: charLink.character_description || null,
          }
        : null,
    };
  });

  let existingModels: CivitaiModelUploadContextResponse['existingModels'] = [];
  if (hasCivitaiKey) {
    try {
      if (deps?.listExistingModelsFn) {
        existingModels = await deps.listExistingModelsFn();
      } else {
        const res = await listMyCivitaiUploads({ deps: { apiKey, fetchFn: deps?.fetchFn } });
        existingModels = res.items;
      }
    } catch {
      existingModels = [];
    }
  }

  const liveOptions = await getLiveCivitaiUploadOptions(apiKey, deps?.fetchFn);

  return {
    hasCivitaiKey,
    localLoras,
    existingModels,
    modelTypes: liveOptions.modelTypes,
    modelCategories: liveOptions.modelCategories,
    baseModels: liveOptions.baseModels,
    baseModelTypes: liveOptions.baseModelTypes,
    attestationRequiredBaseModels: [...CIVITAI_ATTESTATION_BASE_MODELS],
    commercialUseOptions: [...CIVITAI_COMMERCIAL_USE_OPTIONS],
  };
}

/**
 * Publishes or schedules an existing Civitai Draft/Scheduled model or model version.
 */
export async function publishOrRescheduleCivitaiModel(
  req: CivitaiPublishActionRequest,
  deps?: CivitaiDraftsServiceDeps
): Promise<{
  status: 'Scheduled' | 'Published';
  publishedAt: string;
  url: string;
}> {
  const apiKey = (deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  if (!apiKey) {
    throw new Error('CIVITAI_API_KEY is not configured.');
  }
  const modelId = Number(req.modelId);
  if (!Number.isInteger(modelId) || modelId <= 0) {
    throw new Error('Valid Civitai modelId is required.');
  }

  let scheduledDateIso: string | null = null;
  if (req.action === 'schedule') {
    const parsed = req.scheduledAt ? new Date(req.scheduledAt) : null;
    if (!parsed || Number.isNaN(parsed.getTime()) || parsed.getTime() <= Date.now()) {
      throw new Error('scheduledAt must be a valid future date/time.');
    }
    scheduledDateIso = parsed.toISOString();
  }

  const client = new CivitaiTrpcClient(apiKey, deps);
  const superjsonMeta = scheduledDateIso ? { values: { publishedAt: ['Date'] } } : undefined;

  if (req.targetType === 'version') {
    const versionId = Number(req.versionId);
    if (!Number.isInteger(versionId) || versionId <= 0) {
      throw new Error('Valid Civitai versionId is required when publishing a version.');
    }
    await client.mutate(
      'modelVersion.publish',
      scheduledDateIso ? { id: versionId, publishedAt: scheduledDateIso } : { id: versionId },
      superjsonMeta
    );
    const nextVersionStatus = scheduledDateIso ? 'Scheduled' : 'Published';
    const versionUrl = `https://civitai.com/models/${modelId}?modelVersionId=${versionId}`;
    const publishedAt = scheduledDateIso ?? new Date().toISOString();
    if (scheduledDateIso) {
      const meta = lookupLocalModelScheduleMeta(modelId, versionId);
      recordCivitaiScheduledEvent({
        key: `version-${versionId}`,
        kind: 'model',
        label: meta.label,
        scheduledAt: scheduledDateIso,
        status: 'scheduled',
        targetType: 'version',
        modelId,
        versionId,
        modelType: meta.modelType,
        baseModel: meta.baseModel,
        url: versionUrl,
        wizardUrl: `https://civitai.com/models/${modelId}/wizard`,
        publishedUrl: versionUrl,
      });
    } else {
      markCivitaiScheduledEventPublished(`version-${versionId}`, {
        publishedUrl: versionUrl,
        publishedAt,
      });
    }
    recordCivitaiModelStatusChange({
      civitaiModelId: modelId,
      civitaiVersionId: versionId,
      nextStatus: nextVersionStatus,
      reason: 'draft-version-published',
    });
    clearCivitaiUserProfileCache();
    return {
      status: nextVersionStatus,
      publishedAt,
      url: versionUrl,
    };
  }

  const versionIds = Array.isArray(req.versionIds)
    ? req.versionIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
    : undefined;

  await client.mutate(
    'model.publish',
    {
      id: modelId,
      ...(versionIds && versionIds.length > 0 ? { versionIds } : {}),
      ...(scheduledDateIso ? { publishedAt: scheduledDateIso } : {}),
    },
    superjsonMeta
  );
  const nextModelStatus = scheduledDateIso ? 'Scheduled' : 'Published';
  const modelUrl = `https://civitai.com/models/${modelId}`;
  const publishedAt = scheduledDateIso ?? new Date().toISOString();
  if (scheduledDateIso) {
    const meta = lookupLocalModelScheduleMeta(modelId, versionIds?.[0] ?? null);
    recordCivitaiScheduledEvent({
      key: `model-${modelId}`,
      kind: 'model',
      label: meta.label,
      scheduledAt: scheduledDateIso,
      status: 'scheduled',
      targetType: 'model',
      modelId,
      versionId: versionIds?.[0] ?? null,
      modelType: meta.modelType,
      baseModel: meta.baseModel,
      url: modelUrl,
      wizardUrl: `https://civitai.com/models/${modelId}/wizard`,
      publishedUrl: modelUrl,
    });
  } else {
    markCivitaiScheduledEventPublished(`model-${modelId}`, {
      publishedUrl: modelUrl,
      publishedAt,
    });
  }
  recordCivitaiModelStatusChange({
    civitaiModelId: modelId,
    nextStatus: nextModelStatus,
    reason: 'draft-model-published',
  });
  clearCivitaiUserProfileCache();

  return {
    status: nextModelStatus,
    publishedAt,
    url: modelUrl,
  };
}
