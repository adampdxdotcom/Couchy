import { db } from '../../../db.ts';
import { appConfig } from '../../../config.ts';
import {
  buildCivitaiUrl,
  normalizeCivitaiData,
  resolveCivitaiDomain,
  type CivitaiDomain,
} from '../core/civitaiHttpAndParse.ts';
import {
  applyCivitaiEnrichmentToModel,
  cacheModelPreviewImages,
  invalidateInstalledModelsCache,
} from './civitaiModelEnrichmentService.ts';
import {
  extractCivitaiCreatorUsername,
  extractCivitaiModelStats,
} from './civitaiModelStatsHelper.ts';
import { resolveCivitaiModelLiveStatus } from '../sharing/civitaiAutoShareService.ts';
import {
  fetchAllRawCreatorModels,
  resolveAuthenticatedCivitaiUsername,
  type CivitaiCreatorModelsDeps,
} from '../profile/civitaiCreatorAccountService.ts';
import type { CivitaiMyUploadModelItem } from '../../../../shared/apiTypes.ts';

const MY_UPLOADS_MEMORY_TTL_MS = 60 * 1000;

let cachedUploadsMem: {
  username: string;
  items: CivitaiMyUploadModelItem[];
  expiresAt: number;
} | null = null;

function mapRawUploadsWithLocalLinks(
  rawEntries: Array<{ model: any; domain: CivitaiDomain }>,
  fallbackUsername: string
): CivitaiMyUploadModelItem[] {
  const localModels = db
    .prepare(
      `SELECT id, filename, civitai_version_id, sha256_hash, autov2_hash
       FROM models`
    )
    .all() as Array<{
    id: number;
    filename: string;
    civitai_version_id: string | null;
    sha256_hash: string | null;
    autov2_hash: string | null;
  }>;

  const byVersionId = new Map<string, { id: number; filename: string }>();
  const byHash = new Map<string, { id: number; filename: string }>();
  for (const m of localModels) {
    if (m.civitai_version_id) {
      byVersionId.set(String(m.civitai_version_id).trim(), { id: m.id, filename: m.filename });
    }
    if (m.sha256_hash) {
      byHash.set(m.sha256_hash.trim().toUpperCase(), { id: m.id, filename: m.filename });
    }
    if (m.autov2_hash) {
      byHash.set(m.autov2_hash.trim().toUpperCase(), { id: m.id, filename: m.filename });
    }
  }

  return rawEntries.map(({ model, domain }) => {
    const modelId = String(model.id);
    const creatorUsername = extractCivitaiCreatorUsername(model) || fallbackUsername;
    const rawVersions = Array.isArray(model.modelVersions) ? model.modelVersions : [];
    const firstVer = rawVersions[0];
    const previewUrl =
      firstVer?.images?.find((img: any) => img?.type !== 'video' && img?.url)?.url || null;

    const versions = rawVersions.map((ver: any) => {
      const versionId = String(ver.id);
      const verDomain = resolveCivitaiDomain(model, ver, domain);
      const hashes: string[] = [];
      for (const f of Array.isArray(ver.files) ? ver.files : []) {
        if (f?.hashes?.SHA256) hashes.push(String(f.hashes.SHA256).trim().toUpperCase());
        if (f?.hashes?.AutoV2) hashes.push(String(f.hashes.AutoV2).trim().toUpperCase());
      }

      let linked = byVersionId.get(versionId) || null;
      if (!linked) {
        for (const h of hashes) {
          const hit = byHash.get(h);
          if (hit) {
            linked = hit;
            break;
          }
        }
      }

      const vStats = ver?.stats || {};
      const rawVerPub = ver?.publishedAt ?? ver?.createdAt;
      const verPubMs = typeof rawVerPub === 'string' && rawVerPub.trim() ? Date.parse(rawVerPub) : NaN;
      return {
        versionId,
        versionName: String(ver.name || 'Version'),
        baseModel: typeof ver.baseModel === 'string' ? ver.baseModel : null,
        publishedAt: Number.isFinite(verPubMs) && verPubMs > 0 ? new Date(verPubMs).toISOString() : null,
        civitaiUrl: buildCivitaiUrl(modelId, versionId, verDomain),
        downloadCount: Math.max(0, Number(vStats.downloadCount || 0)),
        thumbsUpCount: Math.max(0, Number(vStats.thumbsUpCount || 0)),
        thumbsDownCount: Math.max(0, Number(vStats.thumbsDownCount || 0)),
        hashes,
        alreadyLinkedModelId: linked?.id ?? null,
        alreadyLinkedFilename: linked?.filename ?? null,
      };
    });

    const stats = extractCivitaiModelStats(model);
    const mStats = model?.stats || {};
    const mRank = model?.rank || {};
    const collectedCount = Math.max(
      0,
      Number(
        mStats.collectedCount ??
          mStats.collectedCountAllTime ??
          mRank.collectedCountAllTime ??
          mStats.favoriteCount ??
          0
      )
    );
    const generationCount = Math.max(
      0,
      Number(
        mStats.generationCount ??
          mStats.generationCountAllTime ??
          mRank.generationCountAllTime ??
          0
      )
    );

    // Resolve earliest publish date across model and versions for accurate launch drop markers
    const publishCandidates: number[] = [];
    for (const rawTs of [
      model?.publishedAt,
      model?.createdAt,
      ...rawVersions.map((v: any) => v?.publishedAt ?? v?.createdAt),
    ]) {
      if (typeof rawTs !== 'string' || !rawTs.trim()) continue;
      const ms = Date.parse(rawTs);
      if (Number.isFinite(ms) && ms > 0) publishCandidates.push(ms);
    }
    const publishedAt =
      publishCandidates.length > 0 ? new Date(Math.min(...publishCandidates)).toISOString() : null;

    return {
      civitaiId: modelId,
      name: String(model.name || `Model #${modelId}`),
      type: String(model.type || 'LORA'),
      creatorUsername,
      domain,
      civitaiUrl: buildCivitaiUrl(modelId, null, domain) || `https://${domain}/models/${modelId}`,
      previewUrl,
      publishedAt,
      stats: {
        downloadCount: stats.downloadCount,
        thumbsUpCount: stats.thumbsUpCount,
        thumbsDownCount: stats.thumbsDownCount,
        commentCount: stats.commentCount,
        tippedAmountCount: stats.tippedAmountCount,
        collectedCount,
        generationCount,
      },
      versions,
    };
  });
}

/**
 * Lists the authenticated Civitai user's uploaded models and versions with local link status.
 */
export async function listMyCivitaiUploads(options?: {
  forceRefresh?: boolean;
  deps?: CivitaiCreatorModelsDeps;
}): Promise<{
  username: string | null;
  hasCivitaiKey: boolean;
  items: CivitaiMyUploadModelItem[];
}> {
  const key = (options?.deps?.apiKey ?? appConfig.civitaiApiKey ?? '').trim();
  const hasCivitaiKey = Boolean(key || options?.deps?.whoAmIFn);
  const username = await resolveAuthenticatedCivitaiUsername({
    forceRefresh: options?.forceRefresh,
    deps: options?.deps,
  });

  if (!username) {
    return { username: null, hasCivitaiKey, items: [] };
  }

  if (
    !options?.forceRefresh &&
    !options?.deps?.fetchFn &&
    cachedUploadsMem &&
    cachedUploadsMem.username.toLowerCase() === username.toLowerCase() &&
    cachedUploadsMem.expiresAt > Date.now()
  ) {
    // Recompute local link status cheaply over cached upload items
    const rawCached = cachedUploadsMem.items;
    const localRows = db
      .prepare(`SELECT id, filename, civitai_version_id, sha256_hash, autov2_hash FROM models`)
      .all() as any[];
    const byVer = new Map<string, { id: number; filename: string }>();
    const byHash = new Map<string, { id: number; filename: string }>();
    for (const m of localRows) {
      if (m.civitai_version_id) byVer.set(String(m.civitai_version_id).trim(), m);
      if (m.sha256_hash) byHash.set(m.sha256_hash.trim().toUpperCase(), m);
      if (m.autov2_hash) byHash.set(m.autov2_hash.trim().toUpperCase(), m);
    }

    return {
      username,
      hasCivitaiKey,
      items: rawCached.map((item) => ({
        ...item,
        versions: item.versions.map((v) => {
          const hit =
            byVer.get(v.versionId) ||
            v.hashes.map((h) => byHash.get(h)).find(Boolean) ||
            null;
          return {
            ...v,
            alreadyLinkedModelId: hit?.id ?? null,
            alreadyLinkedFilename: hit?.filename ?? null,
          };
        }),
      })),
    };
  }

  const rawEntries = await fetchAllRawCreatorModels(username, options?.deps);
  const mapped = mapRawUploadsWithLocalLinks(rawEntries, username);

  if (!options?.deps?.fetchFn) {
    cachedUploadsMem = {
      username,
      items: mapped,
      expiresAt: Date.now() + MY_UPLOADS_MEMORY_TTL_MS,
    };
  }

  return { username, hasCivitaiKey, items: mapped };
}

/**
 * Matches the authenticated user's Civitai uploads against local `models` rows by SHA-256 / AutoV2 hash
 * or existing Civitai version IDs, auto-linking unlinked LoRAs and flagging `is_own_civitai_upload`.
 */
export async function autoMatchOwnCivitaiUploads(options?: {
  deps?: CivitaiCreatorModelsDeps;
}): Promise<{
  username: string | null;
  checkedUploads: number;
  newlyLinkedCount: number;
  updatedOwnFlagsCount: number;
}> {
  const username = await resolveAuthenticatedCivitaiUsername({ deps: options?.deps });
  if (!username) {
    return { username: null, checkedUploads: 0, newlyLinkedCount: 0, updatedOwnFlagsCount: 0 };
  }

  const rawEntries = await fetchAllRawCreatorModels(username, options?.deps);
  if (rawEntries.length === 0) {
    return { username, checkedUploads: 0, newlyLinkedCount: 0, updatedOwnFlagsCount: 0 };
  }

  interface UploadCandidate {
    modelObj: any;
    versionObj: any;
    domain: CivitaiDomain;
    versionId: string;
    modelId: string;
  }

  const bySha256 = new Map<string, UploadCandidate>();
  const byAutoV2 = new Map<string, UploadCandidate>();
  const byVersionId = new Map<string, UploadCandidate>();

  for (const { model, domain } of rawEntries) {
    const modelId = String(model.id);
    for (const ver of Array.isArray(model.modelVersions) ? model.modelVersions : []) {
      const versionId = String(ver.id);
      const verDomain = resolveCivitaiDomain(model, ver, domain);
      const cand: UploadCandidate = {
        modelObj: model,
        versionObj: ver,
        domain: verDomain,
        versionId,
        modelId,
      };
      byVersionId.set(versionId, cand);

      for (const f of Array.isArray(ver.files) ? ver.files : []) {
        if (f?.hashes?.SHA256) {
          bySha256.set(String(f.hashes.SHA256).trim().toUpperCase(), cand);
        }
        if (f?.hashes?.AutoV2) {
          byAutoV2.set(String(f.hashes.AutoV2).trim().toUpperCase(), cand);
        }
      }
    }
  }

  const localModels = db
    .prepare(
      `SELECT id, filename, sha256_hash, autov2_hash, civitai_id, civitai_version_id,
              civitai_url, civitai_creator_username, is_own_civitai_upload
       FROM models`
    )
    .all() as any[];

  let newlyLinkedCount = 0;
  let updatedOwnFlagsCount = 0;

  for (const row of localModels) {
    const existingVerId = row.civitai_version_id ? String(row.civitai_version_id).trim() : null;
    const shaKey = row.sha256_hash ? String(row.sha256_hash).trim().toUpperCase() : null;
    const v2Key = row.autov2_hash ? String(row.autov2_hash).trim().toUpperCase() : null;

    const matched =
      (existingVerId ? byVersionId.get(existingVerId) : undefined) ||
      (shaKey ? bySha256.get(shaKey) : undefined) ||
      (v2Key ? byAutoV2.get(v2Key) : undefined);

    if (!matched) {
      // Also flag models already linked whose stored creator matches whoami
      if (
        row.civitai_creator_username &&
        String(row.civitai_creator_username).toLowerCase() === username.toLowerCase() &&
        !row.is_own_civitai_upload
      ) {
        db.prepare(`UPDATE models SET is_own_civitai_upload = 1 WHERE id = ?`).run(row.id);
        updatedOwnFlagsCount++;
      }
      continue;
    }

    const wasUnlinked = !row.civitai_url && !row.civitai_id && !row.civitai_version_id;
    const meta = normalizeCivitaiData(
      matched.modelObj,
      matched.versionObj,
      row.filename,
      matched.domain
    );
    const stats = extractCivitaiModelStats(matched.modelObj, matched.versionObj);
    const creator = extractCivitaiCreatorUsername(matched.modelObj, matched.versionObj) || username;

    const cacheKey = `m${row.id}_${meta.civitaiVersionId || row.autov2_hash || 'v'}`;
    const cachedPreviews = options?.deps?.fetchFn
      ? []
      : await cacheModelPreviewImages(cacheKey, meta.previewImages);

    applyCivitaiEnrichmentToModel(row.id, meta, cachedPreviews, {
      creatorUsername: creator,
      isOwnUpload: true,
      stats,
      overwriteCivitaiLink: wasUnlinked,
      civitaiModelStatus: resolveCivitaiModelLiveStatus(matched.modelObj, matched.versionObj),
    });

    if (wasUnlinked) {
      newlyLinkedCount++;
    } else if (!row.is_own_civitai_upload || !row.civitai_creator_username) {
      updatedOwnFlagsCount++;
    }
  }

  if (newlyLinkedCount > 0 || updatedOwnFlagsCount > 0) {
    invalidateInstalledModelsCache();
  }

  return {
    username,
    checkedUploads: rawEntries.length,
    newlyLinkedCount,
    updatedOwnFlagsCount,
  };
}
