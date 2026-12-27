import { db } from '../../../db.ts';
import { parseUtcMs } from '../core/civitaiParseUtils.ts';
import type { CivitaiUserProfileResponse } from '../../../../shared/apiTypes.ts';
import type { CivitaiGrowthLeaderboardOption } from '../../../../shared/civitaiPerformanceTypes.ts';

const CREATOR_HEARTBEAT_MS = 6 * 60 * 60 * 1000;
const LEADERBOARD_HEARTBEAT_MS = 20 * 60 * 60 * 1000;

export interface CreatorSnapshotRow {
  id: number;
  captured_at: string;
  follower_count: number;
  download_count: number;
  generation_count: number;
  upload_count: number;
  thumbs_up_count: number;
  tipped_amount_count: number;
}

export interface LeaderboardSnapshotRow {
  id: number;
  captured_at: string;
  domain: string;
  leaderboard_id: string;
  leaderboard_title: string;
  position: number;
  score: number | null;
}

export interface ModelSnapshotRow {
  id: number;
  civitai_model_id: string;
  captured_at: string;
  download_count: number;
}

export function makeLeaderboardKey(domain: string, leaderboardId: string): string {
  return `${domain}:${leaderboardId}`;
}

/**
 * Persists deduplicated creator-level metric snapshots and dual-domain leaderboard ranks
 * from a fetched Civitai user profile response.
 */
export function recordCivitaiCreatorProfileSnapshots(
  profile: Pick<
    CivitaiUserProfileResponse,
    'connected' | 'stats' | 'leaderboardRanks' | 'leaderboardRanksByDomain'
  >,
  nowIso: string = new Date().toISOString()
): { creatorInserted: boolean; leaderboardInsertedCount: number } {
  if (!profile.connected) {
    return { creatorInserted: false, leaderboardInsertedCount: 0 };
  }

  const nowMs = parseUtcMs(nowIso) || Date.now();
  let creatorInserted = false;
  let leaderboardInsertedCount = 0;

  const s = profile.stats;
  const hasAnyCreatorMetric =
    s.followerCount !== null ||
    s.downloadCount !== null ||
    s.generationCount !== null ||
    s.uploadCount !== null ||
    s.thumbsUpCount !== null ||
    s.tippedAmountCount !== null;

  const tx = db.transaction(() => {
    if (hasAnyCreatorMetric) {
      const latest = db
        .prepare(
          `SELECT * FROM civitai_creator_metric_snapshots
           ORDER BY captured_at DESC, id DESC
           LIMIT 1`
        )
        .get() as CreatorSnapshotRow | undefined;

      const followers = Math.max(0, Number(s.followerCount ?? latest?.follower_count ?? 0));
      const downloads = Math.max(0, Number(s.downloadCount ?? latest?.download_count ?? 0));
      const generations = Math.max(0, Number(s.generationCount ?? latest?.generation_count ?? 0));
      const uploads = Math.max(0, Number(s.uploadCount ?? latest?.upload_count ?? 0));
      const thumbsUp = Math.max(0, Number(s.thumbsUpCount ?? latest?.thumbs_up_count ?? 0));
      const tipped = Math.max(0, Number(s.tippedAmountCount ?? latest?.tipped_amount_count ?? 0));

      const changed =
        !latest ||
        Number(latest.follower_count) !== followers ||
        Number(latest.download_count) !== downloads ||
        Number(latest.generation_count) !== generations ||
        Number(latest.upload_count) !== uploads ||
        Number(latest.thumbs_up_count) !== thumbsUp ||
        Number(latest.tipped_amount_count) !== tipped;

      const lastMs = latest ? parseUtcMs(latest.captured_at) : 0;
      const heartbeatDue = !latest || (lastMs > 0 && nowMs - lastMs >= CREATOR_HEARTBEAT_MS);

      if (changed || heartbeatDue) {
        db.prepare(
          `INSERT INTO civitai_creator_metric_snapshots (
             captured_at, follower_count, download_count, generation_count,
             upload_count, thumbs_up_count, tipped_amount_count
           ) VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(nowIso, followers, downloads, generations, uploads, thumbsUp, tipped);
        creatorInserted = true;
      }
    }

    // Collect dual-domain leaderboard entries (falling back to top-level leaderboardRanks if needed)
    const domainEntries: Array<{
      domain: 'civitai.com' | 'civitai.red';
      leaderboardId: string;
      title: string;
      position: number;
      score: number | null;
    }> = [];

    const byDomain = profile.leaderboardRanksByDomain;
    if (byDomain) {
      for (const domain of ['civitai.com', 'civitai.red'] as const) {
        for (const r of byDomain[domain] || []) {
          if (!r?.leaderboardId || !Number.isFinite(r.position) || r.position <= 0) continue;
          domainEntries.push({
            domain,
            leaderboardId: r.leaderboardId.trim(),
            title: (r.title || r.leaderboardId).trim(),
            position: Math.round(r.position),
            score:
              r.score !== null && r.score !== undefined && Number.isFinite(r.score)
                ? Math.round(r.score)
                : null,
          });
        }
      }
    } else {
      for (const r of profile.leaderboardRanks || []) {
        if (!r?.leaderboardId || !Number.isFinite(r.position) || r.position <= 0) continue;
        domainEntries.push({
          domain: r.url?.includes('civitai.red') ? 'civitai.red' : 'civitai.com',
          leaderboardId: r.leaderboardId.trim(),
          title: (r.title || r.leaderboardId).trim(),
          position: Math.round(r.position),
          score:
            r.score !== null && r.score !== undefined && Number.isFinite(r.score)
              ? Math.round(r.score)
              : null,
        });
      }
    }

    const selectLatestBoard = db.prepare(
      `SELECT * FROM civitai_leaderboard_snapshots
       WHERE domain = ? AND leaderboard_id = ?
       ORDER BY captured_at DESC, id DESC
       LIMIT 1`
    );
    const insertBoard = db.prepare(
      `INSERT INTO civitai_leaderboard_snapshots (
         captured_at, domain, leaderboard_id, leaderboard_title, position, score
       ) VALUES (?, ?, ?, ?, ?, ?)`
    );

    const seenBoardKeys = new Set<string>();
    for (const entry of domainEntries) {
      const dedupeKey = makeLeaderboardKey(entry.domain, entry.leaderboardId).toLowerCase();
      if (seenBoardKeys.has(dedupeKey)) continue;
      seenBoardKeys.add(dedupeKey);

      const latest = selectLatestBoard.get(entry.domain, entry.leaderboardId) as
        | LeaderboardSnapshotRow
        | undefined;
      const changed =
        !latest ||
        Number(latest.position) !== entry.position ||
        (latest.score ?? null) !== entry.score ||
        latest.leaderboard_title !== entry.title;
      const lastMs = latest ? parseUtcMs(latest.captured_at) : 0;
      const heartbeatDue = !latest || (lastMs > 0 && nowMs - lastMs >= LEADERBOARD_HEARTBEAT_MS);

      if (changed || heartbeatDue) {
        insertBoard.run(
          nowIso,
          entry.domain,
          entry.leaderboardId,
          entry.title,
          entry.position,
          entry.score
        );
        leaderboardInsertedCount += 1;
      }
    }
  });

  tx();
  return { creatorInserted, leaderboardInsertedCount };
}

/**
 * Lists all historically tracked leaderboard boards across `civitai.com` and `civitai.red`.
 */
export function listTrackedCivitaiLeaderboards(): CivitaiGrowthLeaderboardOption[] {
  const rows = db
    .prepare(
      `SELECT
         domain,
         leaderboard_id,
         MIN(position) AS best_position,
         COUNT(*) AS snapshot_count,
         MAX(captured_at) AS max_captured_at
       FROM civitai_leaderboard_snapshots
       GROUP BY domain, leaderboard_id`
    )
    .all() as Array<{
    domain: string;
    leaderboard_id: string;
    best_position: number;
    snapshot_count: number;
    max_captured_at: string;
  }>;

  const latestStmt = db.prepare(
    `SELECT leaderboard_title, position, score, captured_at
     FROM civitai_leaderboard_snapshots
     WHERE domain = ? AND leaderboard_id = ?
     ORDER BY captured_at DESC, id DESC
     LIMIT 1`
  );

  const options: CivitaiGrowthLeaderboardOption[] = rows.map((row) => {
    const latest = latestStmt.get(row.domain, row.leaderboard_id) as
      | { leaderboard_title: string; position: number; score: number | null; captured_at: string }
      | undefined;
    const domain = row.domain === 'civitai.red' ? 'civitai.red' : 'civitai.com';
    return {
      key: makeLeaderboardKey(domain, row.leaderboard_id),
      domain,
      leaderboardId: row.leaderboard_id,
      title: latest?.leaderboard_title || row.leaderboard_id,
      latestPosition: Number(latest?.position ?? row.best_position),
      bestPosition: Number(row.best_position),
      latestScore: latest?.score ?? null,
      latestCapturedAt: latest?.captured_at || row.max_captured_at,
      snapshotCount: Number(row.snapshot_count || 0),
    };
  });

  // Sort civitai.com first, then best current rank ascending, then title
  options.sort((a, b) => {
    if (a.domain !== b.domain) return a.domain === 'civitai.com' ? -1 : 1;
    if (a.latestPosition !== b.latestPosition) return a.latestPosition - b.latestPosition;
    return a.title.localeCompare(b.title);
  });

  return options;
}
