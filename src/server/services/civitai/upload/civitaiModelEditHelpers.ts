import { db } from '../../../db.ts';
import type { CivitaiMcpClientDeps } from '../core/civitaiMcpClient.ts';
import type { CivitaiTrpcClientDeps } from '../core/civitaiTrpcClient.ts';
import { CIVITAI_COMMERCIAL_USE_OPTIONS } from './civitaiModelDraftsService.ts';
import { buildCivitaiImagePreviewUrl as buildCivitaiImagePreviewUrlBase } from '../core/civitaiUrlAndDomain.ts';
import type {
  CivitaiCommercialUseOption,
  CivitaiModelEditDetailsResponse,
} from '../../../../shared/civitaiUploadTypes.ts';

const ALLOWED_COMMERCIAL_SET = new Set<string>(CIVITAI_COMMERCIAL_USE_OPTIONS);

export const ALLOWED_MODEL_STATUSES = new Set<string>([
  'Draft',
  'Training',
  'Published',
  'Scheduled',
  'Unpublished',
  'UnpublishedViolation',
  'GatherInterest',
  'Deleted',
]);

export const MAX_SAMPLE_IMAGES = 20;

export interface CivitaiModelEditDeps extends CivitaiTrpcClientDeps {
  apiKey?: string;
  mcpDeps?: CivitaiMcpClientDeps;
}

export class CivitaiModelEditValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CivitaiModelEditValidationError';
  }
}

/** Strips dangerous tags/event handlers from user-supplied rich-text HTML before sending to Civitai. */
export function sanitizePostHtml(raw: string | null | undefined): string {
  if (!raw || !raw.trim()) return '';
  return raw
    .replace(/<(script|iframe|object|embed|style)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|iframe|object|embed)\b[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/href\s*=\s*(["'])\s*javascript:[^"']*\1/gi, 'href="#"')
    .trim();
}

/** Deduplicates, trims, and caps a list of user-supplied strings (tags or trigger words). */
export function normalizeStringList(items: unknown, maxItems: number): string[] {
  if (!Array.isArray(items)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    const clean = String(raw || '').trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

/** Normalizes commercial-use checkboxes against Civitai's allowed option set. */
export function normalizeCommercialUse(raw: unknown): CivitaiCommercialUseOption[] {
  if (!Array.isArray(raw)) return ['Image', 'RentCivit'];
  const filtered = raw.filter((v): v is CivitaiCommercialUseOption =>
    ALLOWED_COMMERCIAL_SET.has(String(v))
  );
  return filtered.length > 0 ? filtered : ['None'];
}

export function buildCivitaiImagePreviewUrl(rawUrl: string): string {
  return buildCivitaiImagePreviewUrlBase(rawUrl, 320);
}

/** Looks up the first local character linked to a Civitai model ID or any of its version IDs. */
export function lookupLinkedCharacterForModel(
  civitaiModelId: number,
  versionIds: number[]
): CivitaiModelEditDetailsResponse['linkedCharacter'] {
  const idStr = String(civitaiModelId);
  const direct = db
    .prepare(
      `SELECT c.id, c.name, c.portrait_image_id
       FROM models m
       JOIN character_loras cl ON cl.model_id = m.id
       JOIN characters c ON c.id = cl.character_id
       WHERE m.civitai_id = ?
       ORDER BY cl.id ASC
       LIMIT 1`
    )
    .get(idStr) as { id: number; name: string; portrait_image_id: number | null } | undefined;

  if (direct) {
    return {
      id: Number(direct.id),
      name: String(direct.name),
      portraitImageId: direct.portrait_image_id ? Number(direct.portrait_image_id) : null,
    };
  }

  for (const vid of versionIds) {
    const byVer = db
      .prepare(
        `SELECT c.id, c.name, c.portrait_image_id
         FROM models m
         JOIN character_loras cl ON cl.model_id = m.id
         JOIN characters c ON c.id = cl.character_id
         WHERE m.civitai_version_id = ?
         ORDER BY cl.id ASC
         LIMIT 1`
      )
      .get(String(vid)) as { id: number; name: string; portrait_image_id: number | null } | undefined;
    if (byVer) {
      return {
        id: Number(byVer.id),
        name: String(byVer.name),
        portraitImageId: byVer.portrait_image_id ? Number(byVer.portrait_image_id) : null,
      };
    }
  }
  return null;
}
