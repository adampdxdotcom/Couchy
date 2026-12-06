import React, { useCallback, useEffect, useState } from 'react';
import { BarChart3, FileText, TrendingUp, Upload } from 'lucide-react';
import { api } from '../api/client.ts';
import type { CharacterProfile } from '../shared/types.ts';
import type { CivitaiUserProfileResponse } from '../shared/apiTypes.ts';
import type { CivitaiDraftModelItem } from '../shared/civitaiUploadTypes.ts';
import { CivitaiProfileSidebar } from './civitai/CivitaiProfileSidebar.tsx';
import { CivitaiModelUploaderSection } from './civitai/CivitaiModelUploaderSection.tsx';
import { CivitaiUploadedModelsPerformanceSection } from './civitai/CivitaiUploadedModelsPerformanceSection.tsx';
import { CivitaiGrowthSection } from './civitai/CivitaiGrowthSection.tsx';
import { CivitaiArticlesSection } from './civitai/CivitaiArticlesSection.tsx';

type CivitaiWorkspaceSubTab = 'upload' | 'stats' | 'growth' | 'articles';

const ACTIVE_TAB_STORAGE_KEY = 'couchy.civitai.activeTab';
const STATS_AUTO_REFRESH_INTERVAL_MS = 60_000;

const WORKSPACE_TABS: Array<{
  id: CivitaiWorkspaceSubTab;
  label: string;
  Icon: React.FC<{ className?: string }>;
}> = [
  { id: 'upload', label: 'Model Upload', Icon: Upload },
  { id: 'stats', label: 'Model Stats', Icon: BarChart3 },
  { id: 'growth', label: 'Growth', Icon: TrendingUp },
  { id: 'articles', label: 'Articles', Icon: FileText },
];

function readInitialTab(): CivitaiWorkspaceSubTab {
  try {
    const saved = window.localStorage.getItem(ACTIVE_TAB_STORAGE_KEY);
    if (saved === 'upload' || saved === 'stats' || saved === 'growth' || saved === 'articles') {
      return saved;
    }
  } catch {
    // ignore storage access errors
  }
  return 'upload';
}

interface CivitaiWorkspaceViewProps {
  characters: CharacterProfile[];
  onOpenCharacter: (characterId: number) => void;
  onOpenCharactersTab: () => void;
}

/**
 * Top-level Civitai workspace tab laid out as a narrow sticky left creator profile rail
 * paired with a right tabbed workspace (Model Upload, Model Stats, Articles).
 */
export const CivitaiWorkspaceView: React.FC<CivitaiWorkspaceViewProps> = ({
  characters,
  onOpenCharacter,
  onOpenCharactersTab: _onOpenCharactersTab,
}) => {
  const [activeTab, setActiveTab] = useState<CivitaiWorkspaceSubTab>(readInitialTab);
  const [profile, setProfile] = useState<CivitaiUserProfileResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [avatarFailed, setAvatarFailed] = useState<boolean>(false);
  const [coverFailed, setCoverFailed] = useState<boolean>(false);
  const [performanceRefreshToken, setPerformanceRefreshToken] = useState<number>(0);
  const [silentStatsRefreshToken, setSilentStatsRefreshToken] = useState<number>(0);
  const [scheduledDrafts, setScheduledDrafts] = useState<CivitaiDraftModelItem[]>([]);
  const [isLoadingDrafts, setIsLoadingDrafts] = useState<boolean>(true);

  const selectTab = (tab: CivitaiWorkspaceSubTab) => {
    setActiveTab(tab);
    try {
      window.localStorage.setItem(ACTIVE_TAB_STORAGE_KEY, tab);
    } catch {
      // ignore storage errors
    }
  };

  const loadProfile = useCallback(async (forceRefresh = false, options?: { silent?: boolean }) => {
    const silent = Boolean(options?.silent);
    if (!silent) {
      if (forceRefresh) {
        setIsRefreshing(true);
        setPerformanceRefreshToken((t) => t + 1);
      } else {
        setIsLoading(true);
      }
      setLoadError(null);
    }
    try {
      const data = await api.getCivitaiUserProfile({ refresh: forceRefresh });
      setProfile(data);
      if (!silent) {
        setAvatarFailed(false);
        setCoverFailed(false);
      }
    } catch (err: any) {
      if (!silent) {
        setLoadError(err?.message || 'Failed to load Civitai profile.');
      }
    } finally {
      if (!silent) {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadProfile(false);
  }, [loadProfile]);

  // Silently refresh model performance stats & read cached daily profile snapshot once per minute while visible
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void loadProfile(false, { silent: true });
      setSilentStatsRefreshToken((t) => t + 1);
    }, STATS_AUTO_REFRESH_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
    };
  }, [loadProfile]);

  return (
    <div className="px-5 py-5 max-w-[1440px] mx-auto text-xs">
      <div className="grid grid-cols-1 lg:grid-cols-[310px_minmax(0,1fr)] xl:grid-cols-[336px_minmax(0,1fr)] gap-5 items-start">
        {/* Left Rail: Compact Creator Profile, Stats, Badges (5 newest), Leaderboard (Top 5) */}
        <div className="lg:sticky lg:top-4">
          <CivitaiProfileSidebar
            profile={profile}
            scheduledDrafts={scheduledDrafts}
            isLoadingDrafts={isLoadingDrafts}
            isLoading={isLoading}
            isRefreshing={isRefreshing}
            loadError={loadError}
            avatarFailed={avatarFailed}
            coverFailed={coverFailed}
            onAvatarError={() => setAvatarFailed(true)}
            onCoverError={() => setCoverFailed(true)}
            onRefresh={() => void loadProfile(true)}
          />
        </div>

        {/* Right Workspace: Tabbed Model Upload, Model Stats, and Articles */}
        <div className="min-w-0 space-y-4">
          <div
            role="tablist"
            aria-label="Civitai workspace sections"
            className="inline-flex items-center gap-1 p-1 rounded-xl bg-zinc-900 border border-zinc-800"
          >
            {WORKSPACE_TABS.map(({ id, label, Icon }) => {
              const isActive = activeTab === id;
              return (
                <button
                  key={id}
                  role="tab"
                  type="button"
                  aria-selected={isActive}
                  onClick={() => selectTab(id)}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                    isActive
                      ? 'bg-indigo-600 text-white'
                      : 'text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/70'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>

          {/* Keep inactive tab views mounted via CSS hidden so in-progress drafts/forms persist */}
          <div className={activeTab === 'upload' ? 'block' : 'hidden'}>
            <CivitaiModelUploaderSection
              characters={characters}
              onRefreshWorkspaceProfile={() => void loadProfile(true)}
              refreshDraftsToken={performanceRefreshToken}
              onDraftsChange={setScheduledDrafts}
              onDraftsLoadingChange={setIsLoadingDrafts}
            />
          </div>

          <div className={activeTab === 'stats' ? 'block' : 'hidden'}>
            <CivitaiUploadedModelsPerformanceSection
              characters={characters}
              refreshToken={performanceRefreshToken}
              silentRefreshToken={silentStatsRefreshToken}
              onOpenCharacter={onOpenCharacter}
            />
          </div>

          <div className={activeTab === 'growth' ? 'block' : 'hidden'}>
            <CivitaiGrowthSection
              refreshToken={performanceRefreshToken}
              silentRefreshToken={silentStatsRefreshToken}
            />
          </div>

          <div className={activeTab === 'articles' ? 'block' : 'hidden'}>
            <CivitaiArticlesSection characters={characters} />
          </div>
        </div>
      </div>
    </div>
  );
};
