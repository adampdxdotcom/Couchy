import { db } from '../../db.ts';
import { getCivitaiHeaders } from './civitaiHttpClient.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';

const ENGAGEMENT_ENDPOINT = 'https://civitai.com/api/v1/creator/engagement';
const REQUEST_TIMEOUT_MS = 12_000;
const MAX_PAGES_PER_SWEEP = 5;
const PAGE_LIMIT = 100;
const HEARTBEAT_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface EngagementCollectResult {
  status: 'active' | 'gated' | 'error';
  insertedCount: number;
  scannedItems: number;
  hasViews: boolean;
  note: string | null;
}

function parseUtcMs(raw: string | null | undefined): number {
  if (!raw || !String(raw).trim()) return 0;
  const s = String(raw).trim();
  const normalized = s.includes('T') ? (s.endsWith('Z') ? s : `${s}Z`) : `${s.replace(' ', 'T')}Z`;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : 0;
}

function toOptionalNonNegInt(val: unknown): number | null {
  if (val === null || val === undefined) return null;
  const num = Number(val);
  return Number.isFinite(num) ? Math.max(0, Math.round(num)) : null;
}

function toNonNegInt(val: unknown): number {
  const num = Number(val ?? 0);
  return Number.isFinite(num) ? Math.max(0, Math.round(num)) : 0;
}

interface ParsedEngagementRow {
  entityType: 'image' | 'video' | 'model';
  entityId: number;
  views7d: number | null;
  views30d: number | null;
  viewsAll: number | null;
  reactions7d: number;
  reactions30d: number;
  reactionsAll: number;
  comments7d: number;
  comments30d: number;
  commentsAll: number;
  collects7d: number;
  collects30d: number;
  collectsAll: number;
  downloadsAll: number | null;
  tippedBuzzAll: number;
  nsfwLevel: number | null;
}

function parseEngagementItem(raw: any): ParsedEngagementRow | null {
  const id = Number(raw?.id);
  const type = String(raw?.type || '').toLowerCase();
  if (!Number.isFinite(id) || id <= 0) return null;
  if (type !== 'image' && type !== 'video' && type !== 'model') return null;

  const d7 = raw?.d7 || {};
  const d30 = raw?.d30 || {};
  const all = raw?.allTime || {};

  return {
    entityType: type,
    entityId: id,
    views7d: toOptionalNonNegInt(d7.views),
    views30d: toOptionalNonNegInt(d30.views),
    viewsAll: toOptionalNonNegInt(all.views),
    reactions7d: toNonNegInt(d7.reactions?.total ?? d7.reactions),
    reactions30d: toNonNegInt(d30.reactions?.total ?? d30.reactions),
    reactionsAll: toNonNegInt(all.reactions?.total ?? all.reactions),
    comments7d: toNonNegInt(d7.comments),
    comments30d: toNonNegInt(d30.comments),
    commentsAll: toNonNegInt(all.comments),
    collects7d: toNonNegInt(d7.collects),
    collects30d: toNonNegInt(d30.collects),
    collectsAll: toNonNegInt(all.collects),
    downloadsAll: toOptionalNonNegInt(all.downloads),
    tippedBuzzAll: toNonNegInt(all.tippedBuzz),
    nsfwLevel: toOptionalNonNegInt(raw?.nsfwLevel),
  };
}

/**
 * Opportunistically polls Civitai's `GET /api/v1/creator/engagement` endpoint to capture
 * per-image/video view counts (`d7`, `d30`, `allTime`), collects, and tipped Buzz.
 * Gracefully reports `status: 'gated'` on HTTP 404 (feature-flag rollout) without erroring.
 */
export async function collectCivitaiCreatorEngagement(options: {
  apiKey: string;
  fetchFn?: typeof fetch;
  nowIso?: string;
}): Promise<EngagementCollectResult> {
  const fetchFn = options.fetchFn ?? fetch;
  const nowIso = options.nowIso ?? new Date().toISOString();
  const nowMs = parseUtcMs(nowIso) || Date.now();
  const headers: Record<string, string> = {
    ...getCivitaiHeaders(),
    Authorization: `Bearer ${options.apiKey.trim()}`,
    Accept: 'application/json',
  };

  const collected: ParsedEngagementRow[] = [];
  let cursor: string | null = null;

  for (let page = 0; page < MAX_PAGES_PER_SWEEP; page++) {
    const params = new URLSearchParams({ sort: 'engagement', limit: String(PAGE_LIMIT) });
    if (cursor) params.set('cursor', cursor);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetchFn(`${ENGAGEMENT_ENDPOINT}?${params.toString()}`, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
    } catch (err: unknown) {
      clearTimeout(timer);
      return {
        status: 'error',
        insertedCount: 0,
        scannedItems: collected.length,
        hasViews: false,
        note: getErrorMessage(err, 'Network error probing creator engagement endpoint'),
      };
    } finally {
      clearTimeout(timer);
    }

    if (res.status === 404) {
      return {
        status: 'gated',
        insertedCount: 0,
        scannedItems: 0,
        hasViews: false,
        note: 'Not yet enabled on this Civitai account (HTTP 404 rollout gate); retrying daily.',
      };
    }

    if (!res.ok) {
      return {
        status: 'error',
        insertedCount: 0,
        scannedItems: collected.length,
        hasViews: false,
        note: `HTTP ${res.status} from /api/v1/creator/engagement`,
      };
    }

    const payload = (await res.json().catch(() => null)) as {
      items?: unknown[];
      metadata?: { nextCursor?: string | null };
    } | null;

    const items = Array.isArray(payload?.items) ? payload.items : [];
    for (const raw of items) {
      const parsed = parseEngagementItem(raw);
      if (parsed) collected.push(parsed);
    }

    const nextCursor =
      typeof payload?.metadata?.nextCursor === 'string' && payload.metadata.nextCursor.trim()
        ? payload.metadata.nextCursor.trim()
        : null;
    if (!nextCursor || items.length === 0) break;
    cursor = nextCursor;
  }

  const selectLatest = db.prepare(
    `SELECT captured_at, views_7d, views_30d, views_all,
            reactions_all, comments_all, collects_all, downloads_all, tipped_buzz_all
     FROM civitai_engagement_snapshots
     WHERE entity_type = ? AND entity_id = ?
     ORDER BY captured_at DESC, id DESC
     LIMIT 1`
  );
  const insertStmt = db.prepare(
    `INSERT INTO civitai_engagement_snapshots (
       entity_type, entity_id, captured_at,
       views_7d, views_30d, views_all,
       reactions_7d, reactions_30d, reactions_all,
       comments_7d, comments_30d, comments_all,
       collects_7d, collects_30d, collects_all,
       downloads_all, tipped_buzz_all, nsfw_level
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  let insertedCount = 0;
  let hasViews = false;

  const tx = db.transaction((rows: ParsedEngagementRow[]) => {
    for (const row of rows) {
      if (row.viewsAll !== null || row.views30d !== null || row.views7d !== null) {
        hasViews = true;
      }

      const latest = selectLatest.get(row.entityType, row.entityId) as
        | {
            captured_at: string;
            views_7d: number | null;
            views_30d: number | null;
            views_all: number | null;
            reactions_all: number;
            comments_all: number;
            collects_all: number;
            downloads_all: number | null;
            tipped_buzz_all: number;
          }
        | undefined;

      const changed =
        !latest ||
        (latest.views_7d ?? null) !== row.views7d ||
        (latest.views_30d ?? null) !== row.views30d ||
        (latest.views_all ?? null) !== row.viewsAll ||
        Number(latest.reactions_all) !== row.reactionsAll ||
        Number(latest.comments_all) !== row.commentsAll ||
        Number(latest.collects_all) !== row.collectsAll ||
        (latest.downloads_all ?? null) !== row.downloadsAll ||
        Number(latest.tipped_buzz_all) !== row.tippedBuzzAll;

      const lastMs = latest ? parseUtcMs(latest.captured_at) : 0;
      const heartbeatDue = !latest || (lastMs > 0 && nowMs - lastMs >= HEARTBEAT_INTERVAL_MS);

      if (changed || heartbeatDue) {
        insertStmt.run(
          row.entityType,
          row.entityId,
          nowIso,
          row.views7d,
          row.views30d,
          row.viewsAll,
          row.reactions7d,
          row.reactions30d,
          row.reactionsAll,
          row.comments7d,
          row.comments30d,
          row.commentsAll,
          row.collects7d,
          row.collects30d,
          row.collectsAll,
          row.downloadsAll,
          row.tippedBuzzAll,
          row.nsfwLevel
        );
        insertedCount += 1;
      }
    }
  });

  tx(collected);

  return {
    status: 'active',
    insertedCount,
    scannedItems: collected.length,
    hasViews,
    note: hasViews
      ? `Views active (${collected.length} items scanned)`
      : `Connected (${collected.length} items scanned)`,
  };
}
