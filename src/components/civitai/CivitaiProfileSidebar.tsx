import React, { useState } from 'react';
import {
  AlertTriangle,
  Award,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  Globe,
  Loader2,
  RefreshCw,
  Trophy,
  User,
} from 'lucide-react';
import type { CivitaiDomain, CivitaiLeaderboardRank, CivitaiUserProfileResponse } from '../../shared/apiTypes.ts';
import type { CivitaiDraftModelItem } from '../../shared/civitaiUploadTypes.ts';
import { CivitaiSidebarReleaseCalendar } from './CivitaiSidebarReleaseCalendar.tsx';

const COLLAPSED_LIST_LIMIT = 5;
const RED_DOMAIN_STORAGE_KEY = 'couchy.civitai.useRedDomain';

/** Reads the persisted Civitai Red toggle preference (defaults to ON / civitai.red). */
function readInitialRedDomainPref(): boolean {
  try {
    const saved = window.localStorage.getItem(RED_DOMAIN_STORAGE_KEY);
    if (saved === 'false') return false;
    if (saved === 'true') return true;
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return true;
}

/** Rewrites civitai.com / civitai.red hostnames to the active domain without touching other hosts. */
function toCivitaiDomainUrl(url: string, domain: CivitaiDomain): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host === 'civitai.com' || host === 'www.civitai.com' || host === 'civitai.red' || host === 'www.civitai.red') {
      parsed.hostname = domain;
      return parsed.toString();
    }
    return url;
  } catch {
    return url;
  }
}

/** Resolves the leaderboard list for the active domain, falling back to .com if .red returned empty. */
function resolveDomainLeaderboardRanks(
  profile: CivitaiUserProfileResponse | null,
  activeDomain: CivitaiDomain
): { ranks: CivitaiLeaderboardRank[]; isRedFallbackToCom: boolean } {
  if (!profile) return { ranks: [], isRedFallbackToCom: false };
  const byDomain = profile.leaderboardRanksByDomain;
  if (!byDomain) {
    return { ranks: profile.leaderboardRanks ?? [], isRedFallbackToCom: false };
  }
  const comRanks = byDomain['civitai.com'] ?? profile.leaderboardRanks ?? [];
  const redRanks = byDomain['civitai.red'] ?? [];
  if (activeDomain === 'civitai.red') {
    if (redRanks.length > 0) return { ranks: redRanks, isRedFallbackToCom: false };
    return { ranks: comRanks, isRedFallbackToCom: comRanks.length > 0 };
  }
  return { ranks: comRanks, isRedFallbackToCom: false };
}

interface CivitaiProfileSidebarProps {
  profile: CivitaiUserProfileResponse | null;
  scheduledDrafts?: CivitaiDraftModelItem[];
  isLoadingDrafts?: boolean;
  isLoading: boolean;
  isRefreshing: boolean;
  loadError: string | null;
  avatarFailed: boolean;
  coverFailed: boolean;
  onAvatarError: () => void;
  onCoverError: () => void;
  onRefresh: () => void;
}

function formatCompactCount(val: number): string {
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return val.toLocaleString();
}

function formatJoinDate(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString(undefined, { month: 'short', year: 'numeric' });
}

function formatLinkLabel(url: string, type: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./, '');
    return type && type.toLowerCase() !== 'website' ? `${type} · ${host}` : host;
  } catch {
    return type || url;
  }
}

/**
 * Compact left-column Civitai creator profile rail displaying identity,
 * creator stats first, newest 5 badges (expandable), and top 5 leaderboard ranks (expandable).
 */
export const CivitaiProfileSidebar: React.FC<CivitaiProfileSidebarProps> = ({
  profile,
  scheduledDrafts = [],
  isLoadingDrafts = false,
  isLoading,
  isRefreshing,
  loadError,
  avatarFailed,
  coverFailed,
  onAvatarError,
  onCoverError,
  onRefresh,
}) => {
  const [badgesExpanded, setBadgesExpanded] = useState(false);
  const [ranksExpanded, setRanksExpanded] = useState(false);
  const [useRedDomain, setUseRedDomain] = useState<boolean>(readInitialRedDomainPref);

  const activeDomain: CivitaiDomain = useRedDomain ? 'civitai.red' : 'civitai.com';
  const handleToggleRedDomain = () => {
    setUseRedDomain((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(RED_DOMAIN_STORAGE_KEY, String(next));
      } catch {
        // Ignore storage write errors
      }
      return next;
    });
  };

  const { ranks, isRedFallbackToCom } = resolveDomainLeaderboardRanks(profile, activeDomain);
  const visibleRanks = ranksExpanded ? ranks : ranks.slice(0, COLLAPSED_LIST_LIMIT);
  const hiddenRankCount = Math.max(0, ranks.length - COLLAPSED_LIST_LIMIT);

  // Sync Creator Totals featured rank with the active domain's leaderboard placement when available
  const featuredDomainRank = profile?.stats.leaderboardId
    ? ranks.find((r) => r.isFeatured) ?? null
    : null;
  const activeFeaturedLeaderboardId =
    featuredDomainRank?.leaderboardId ?? profile?.stats.leaderboardId ?? null;
  const activeFeaturedLeaderboardPosition =
    featuredDomainRank?.position ?? profile?.stats.leaderboardPosition ?? null;

  const rawStatItems: Array<{ label: string; value: number | null; prefix?: string; exact?: boolean }> =
    profile
      ? [
          { label: 'Models', value: profile.stats.uploadCount },
          { label: 'Followers', value: profile.stats.followerCount },
          { label: 'Following', value: profile.stats.followingCount },
          { label: 'Downloads', value: profile.stats.downloadCount, exact: true },
          { label: 'Reactions', value: profile.stats.thumbsUpCount },
          { label: 'Generations', value: profile.stats.generationCount },
          { label: 'Buzz Tipped', value: profile.stats.tippedAmountCount },
          {
            label: activeFeaturedLeaderboardId ? `Rank (${activeFeaturedLeaderboardId})` : 'Rank',
            value: activeFeaturedLeaderboardPosition,
            prefix: '#',
            exact: true,
          },
        ]
      : [];
  const statItems = rawStatItems.filter(
    (item): item is { label: string; value: number; prefix?: string; exact?: boolean } =>
      item.value !== null
  );

  const joinedLabel = formatJoinDate(profile?.createdAt ?? null);
  const displayName = profile?.username || 'Civitai Account';
  const initials = displayName.slice(0, 2).toUpperCase();

  const profileHref = profile?.profileUrl ? toCivitaiDomainUrl(profile.profileUrl, activeDomain) : null;
  const accountHref = profile?.accountSettingsUrl
    ? toCivitaiDomainUrl(profile.accountSettingsUrl, activeDomain)
    : null;

  const badges = profile?.badges ?? [];
  const visibleBadges = badgesExpanded ? badges : badges.slice(0, COLLAPSED_LIST_LIMIT);
  const hiddenBadgeCount = Math.max(0, badges.length - COLLAPSED_LIST_LIMIT);

  return (
    <aside className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden text-xs">
      {/* Optional Compact Cover Banner */}
      {profile?.coverImageUrl && !coverFailed && (
        <div className="relative h-20 w-full bg-zinc-950 overflow-hidden">
          <img
            src={profile.coverImageUrl}
            alt="Civitai profile banner"
            referrerPolicy="no-referrer"
            onError={onCoverError}
            className="w-full h-full object-cover opacity-75"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-zinc-900 via-zinc-900/40 to-transparent" />
        </div>
      )}

      {isLoading && !profile ? (
        <div className="flex items-center justify-center gap-2 py-12 px-4 text-zinc-400">
          <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
          <span>Loading Civitai profile…</span>
        </div>
      ) : loadError && !profile ? (
        <div className="p-4 space-y-3">
          <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-200 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <span>{loadError}</span>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-100 font-medium cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Retry</span>
          </button>
        </div>
      ) : profile ? (
        <div className="divide-y divide-zinc-800/80">
          {/* Identity & Actions */}
          <div className="p-4 space-y-3">
            <div className="flex items-start gap-3">
              {profile.avatarUrl && !avatarFailed ? (
                <img
                  src={profile.avatarUrl}
                  alt={displayName}
                  referrerPolicy="no-referrer"
                  onError={onAvatarError}
                  className="w-12 h-12 rounded-xl object-cover border border-zinc-800 bg-zinc-950 shrink-0"
                />
              ) : (
                <div className="w-12 h-12 rounded-xl border border-zinc-800 bg-zinc-950 flex items-center justify-center text-zinc-300 font-display font-semibold text-sm shrink-0">
                  {profile.username ? initials : <User className="w-5 h-5 text-zinc-500" />}
                </div>
              )}

              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <h2
                    className="text-sm font-display font-semibold text-zinc-100 truncate"
                    style={profile.nameplate?.color ? { color: profile.nameplate.color } : undefined}
                  >
                    {displayName}
                  </h2>
                  {/* Compact Red domain switch controlling Profile, Account, and Leaderboard links */}
                  <button
                    type="button"
                    role="switch"
                    aria-checked={useRedDomain}
                    onClick={handleToggleRedDomain}
                    title={
                      useRedDomain
                        ? 'Using civitai.red for profile, account, and leaderboard links (click for civitai.com)'
                        : 'Using civitai.com for profile, account, and leaderboard links (click for civitai.red)'
                    }
                    className="inline-flex items-center gap-1.5 shrink-0 cursor-pointer group focus:outline-none"
                  >
                    <span
                      className={`text-[10px] font-medium transition-colors ${
                        useRedDomain ? 'text-rose-300' : 'text-zinc-500 group-hover:text-zinc-300'
                      }`}
                    >
                      Red
                    </span>
                    <span
                      className={`relative inline-flex h-4 w-7 items-center rounded-full border transition-colors ${
                        useRedDomain
                          ? 'bg-rose-600/90 border-rose-500/80'
                          : 'bg-zinc-800 border-zinc-700 group-hover:border-zinc-600'
                      }`}
                    >
                      <span
                        className={`inline-block h-2.5 w-2.5 rounded-full bg-white shadow-sm transition-transform ${
                          useRedDomain ? 'translate-x-3.5' : 'translate-x-0.5'
                        }`}
                      />
                    </span>
                  </button>
                </div>
                {/* Clean unboxed metadata line */}
                <div className="text-[11px] text-zinc-400 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                  {profile.userId !== null && (
                    <span className="font-mono tabular-nums text-zinc-500">#{profile.userId}</span>
                  )}
                  {profile.tier && (
                    <>
                      <span aria-hidden="true" className="text-zinc-600">·</span>
                      <span className="capitalize text-indigo-300">{profile.tier}</span>
                    </>
                  )}
                  <span aria-hidden="true" className="text-zinc-600">·</span>
                  <span className={profile.connected ? 'text-emerald-400' : 'text-amber-400'}>
                    {profile.connected ? profile.status || 'Connected' : 'Offline'}
                  </span>
                </div>
                <div className="text-[11px] text-zinc-500 flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
                  {joinedLabel && <span>Joined {joinedLabel}</span>}
                  {profile.location && (
                    <>
                      {joinedLabel && <span aria-hidden="true">·</span>}
                      <span>{profile.location}</span>
                    </>
                  )}
                  {profile.isModerator && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-sky-400">Moderator</span>
                    </>
                  )}
                  {profile.muted && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-rose-400">Muted</span>
                    </>
                  )}
                </div>
              </div>
            </div>

            {profile.error && (
              <div className="px-2.5 py-2 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-200 flex items-start gap-2 text-[11px]">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
                <span>{profile.error}</span>
              </div>
            )}

            {profile.bio && (
              <p className="text-[11px] text-zinc-300 leading-relaxed whitespace-pre-line line-clamp-4">
                {profile.bio}
              </p>
            )}

            {/* Compact Action Buttons */}
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              <button
                type="button"
                disabled={isRefreshing}
                onClick={onRefresh}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 text-[11px] font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3 h-3 ${isRefreshing ? 'animate-spin' : ''}`} />
                <span>{isRefreshing ? 'Syncing…' : 'Refresh'}</span>
              </button>

              {profileHref && (
                <a
                  href={profileHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={`Open profile on ${activeDomain}`}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium whitespace-nowrap shrink-0"
                >
                  <span>Profile</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}

              {accountHref && (
                <a
                  href={accountHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={`Open account settings on ${activeDomain}`}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-300 hover:text-zinc-100 text-[11px] font-medium whitespace-nowrap shrink-0"
                >
                  <span>Account</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          </div>

          {/* 1. Creator Stats First */}
          {statItems.length > 0 && (
            <div className="p-4 space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-medium text-zinc-400">Creator Totals</span>
                <span className="text-[10px] text-zinc-500 tabular-nums">
                  Synced{' '}
                  {new Date(profile.syncedAt).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-x-3 gap-y-2.5">
                {statItems.map((stat) => (
                  <div key={stat.label} className="min-w-0">
                    <div className="text-[11px] text-zinc-400 truncate">{stat.label}</div>
                    <div
                      title={`${stat.prefix || ''}${stat.value.toLocaleString()}`}
                      className="text-sm font-display font-semibold font-mono tabular-nums text-zinc-100 mt-0.5"
                    >
                      {stat.prefix || ''}
                      {stat.exact ? stat.value.toLocaleString() : formatCompactCount(stat.value)}
                    </div>
                  </div>
                ))}
              </div>

              {/* Local Couchy Sync Summary */}
              <div className="pt-2.5 border-t border-zinc-800/70 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-zinc-400">
                <div className="flex items-center justify-between gap-1">
                  <span>Eligible Chars</span>
                  <span className="font-mono tabular-nums text-zinc-200">
                    {profile.couchySummary.eligibleCharacterCount}/{profile.couchySummary.totalCharacterCount}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-1">
                  <span>Linked Models</span>
                  <span className="font-mono tabular-nums text-zinc-200">
                    {profile.couchySummary.ownUploadedModelsCount}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-1">
                  <span>Shared Drafts</span>
                  <span className="font-mono tabular-nums text-zinc-200">
                    {profile.couchySummary.sharedDraftCount}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-1">
                  <span>Published Posts</span>
                  <span className="font-mono tabular-nums text-zinc-200">
                    {profile.couchySummary.publishedPostCount}
                  </span>
                </div>
              </div>
            </div>
          )}

          {/* 2. Badges (5 newest by default, expandable) */}
          {badges.length > 0 && (
            <div className="p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-zinc-400">
                  Badges <span className="font-mono tabular-nums text-zinc-500">({badges.length})</span>
                </span>
                {hiddenBadgeCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setBadgesExpanded((prev) => !prev)}
                    className="inline-flex items-center gap-1 text-[11px] text-indigo-300 hover:text-indigo-200 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <span>{badgesExpanded ? 'Show fewer' : `Show all (${badges.length})`}</span>
                    {badgesExpanded ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>
                )}
              </div>

              <div className="space-y-1.5">
                {visibleBadges.map((badge) => (
                  <div
                    key={String(badge.id)}
                    title={badge.description || badge.name}
                    className="flex items-center gap-2 py-1 text-zinc-200"
                  >
                    {badge.imageUrl ? (
                      <img
                        src={badge.imageUrl}
                        alt={badge.name}
                        referrerPolicy="no-referrer"
                        className="w-5 h-5 object-contain shrink-0"
                      />
                    ) : (
                      <Award className="w-4 h-4 text-amber-400 shrink-0" />
                    )}
                    <span className="text-xs truncate">{badge.name}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 3. Leaderboard Ranks (Top 5 by default, expandable) */}
          {ranks.length > 0 && (
            <div className="p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-zinc-400">
                  Leaderboard <span className="font-mono tabular-nums text-zinc-500">({ranks.length})</span>
                  {isRedFallbackToCom && (
                    <span
                      className="ml-1.5 text-[10px] font-normal text-zinc-500"
                      title="civitai.red leaderboard ranks were unavailable; showing civitai.com placements"
                    >
                      (.com fallback)
                    </span>
                  )}
                </span>
                {hiddenRankCount > 0 && (
                  <button
                    type="button"
                    onClick={() => setRanksExpanded((prev) => !prev)}
                    className="inline-flex items-center gap-1 text-[11px] text-indigo-300 hover:text-indigo-200 cursor-pointer whitespace-nowrap shrink-0"
                  >
                    <span>{ranksExpanded ? 'Show fewer' : `Show all (${ranks.length})`}</span>
                    {ranksExpanded ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>
                )}
              </div>

              <div className="divide-y divide-zinc-800/50">
                {visibleRanks.map((rank) => {
                  const rankColorClass =
                    rank.position <= 10
                      ? 'text-amber-300'
                      : rank.isFeatured
                      ? 'text-indigo-300'
                      : 'text-zinc-200';
                  const tooltipParts = [
                    `${rank.title} — Rank #${rank.position.toLocaleString()}`,
                    rank.score !== null ? `Score: ${rank.score.toLocaleString()}` : null,
                    rank.isFeatured ? 'Featured on Civitai profile' : null,
                    rank.description || null,
                  ].filter(Boolean);

                  return (
                    <a
                      key={rank.leaderboardId}
                      href={rank.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={tooltipParts.join(' · ')}
                      className="group flex items-center justify-between gap-2 py-1.5 hover:text-white transition-colors"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <Trophy className="w-3 h-3 text-zinc-600 group-hover:text-amber-400 shrink-0 transition-colors" />
                        <span className="text-xs text-zinc-200 group-hover:text-white truncate">
                          {rank.title}
                        </span>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span className={`font-mono font-semibold tabular-nums text-xs ${rankColorClass}`}>
                          #{rank.position.toLocaleString()}
                        </span>
                        <ExternalLink className="w-3 h-3 text-zinc-600 group-hover:text-zinc-300 transition-colors" />
                      </div>
                    </a>
                  );
                })}
              </div>
            </div>
          )}

          {/* Optional Social Links */}
          {profile.links.length > 0 && (
            <div className="p-4 space-y-1.5">
              <span className="text-[11px] font-medium text-zinc-400 block">Links</span>
              <div className="space-y-1">
                {profile.links.map((link) => (
                  <a
                    key={link.url}
                    href={link.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-between gap-2 py-0.5 text-[11px] text-zinc-300 hover:text-indigo-300 transition-colors"
                  >
                    <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                      <Globe className="w-3 h-3 text-zinc-500 shrink-0" />
                      <span className="truncate">{formatLinkLabel(link.url, link.type)}</span>
                    </span>
                    <ExternalLink className="w-3 h-3 text-zinc-600 shrink-0" />
                  </a>
                ))}
              </div>
            </div>
          )}
          {/* 4. Always-Visible Mini Release Calendar */}
          <CivitaiSidebarReleaseCalendar
            drafts={scheduledDrafts}
            isLoading={isLoadingDrafts}
          />
        </div>
      ) : null}
    </aside>
  );
};
