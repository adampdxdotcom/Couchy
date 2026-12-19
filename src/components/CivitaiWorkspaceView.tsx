import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  BarChart3,
  Bot,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  FileText,
  LayoutGrid,
  Lightbulb,
  Loader2,
  TrendingUp,
  Upload,
  Zap,
} from 'lucide-react';
import { api } from '../api/client.ts';
import type { AppToastMessage, CharacterProfile } from '../shared/types.ts';
import type { CivitaiUserProfileResponse } from '../shared/apiTypes.ts';
import type {
  CivitaiDraftModelItem,
  CivitaiModelUploadJob,
  CivitaiPastScheduledEventItem,
  CivitaiScheduledImagePostItem,
} from '../shared/civitaiUploadTypes.ts';
import type { CivitaiShowcaseScheduleRecord } from '../shared/civitaiShowcaseTypes.ts';
import { lazyNamed } from '../utils/lazyWithRetry.ts';
import { CivitaiProfileSidebar } from './civitai/CivitaiProfileSidebar.tsx';
import { invalidateCivitaiScheduleCache } from './civitai/useCivitaiScheduleData.ts';
import { subscribeCivitaiShowcaseSchedulesChanged } from './civitai/civitaiShowcaseCache.ts';
import type { CivitaiScheduleFocusTarget } from './civitai/civitaiScheduleCalendarUtils.ts';
import { getErrorMessage } from '../shared/errorUtils.ts';

const CivitaiModelUploaderSection = lazyNamed(
  () => import('./civitai/CivitaiModelUploaderSection.tsx'),
  'CivitaiModelUploaderSection'
);
const CivitaiFullScheduleTab = lazyNamed(
  () => import('./civitai/CivitaiFullScheduleTab.tsx'),
  'CivitaiFullScheduleTab'
);
const CivitaiUploadedModelsPerformanceSection = lazyNamed(
  () => import('./civitai/CivitaiUploadedModelsPerformanceSection.tsx'),
  'CivitaiUploadedModelsPerformanceSection'
);
const CivitaiGrowthSection = lazyNamed(
  () => import('./civitai/CivitaiGrowthSection.tsx'),
  'CivitaiGrowthSection'
);
const CivitaiInsightsTab = lazyNamed(
  () => import('./civitai/CivitaiInsightsTab.tsx'),
  'CivitaiInsightsTab'
);
const CivitaiAdvisorTab = lazyNamed(
  () => import('./civitai/CivitaiAdvisorTab.tsx'),
  'CivitaiAdvisorTab'
);
const CivitaiArticlesSection = lazyNamed(
  () => import('./civitai/CivitaiArticlesSection.tsx'),
  'CivitaiArticlesSection'
);
const CivitaiBuzzTab = lazyNamed(
  () => import('./civitai/CivitaiBuzzTab.tsx'),
  'CivitaiBuzzTab'
);
const CivitaiShowcaseManagerTab = lazyNamed(
  () => import('./civitai/CivitaiShowcaseManagerTab.tsx'),
  'CivitaiShowcaseManagerTab'
);

const CivitaiSubTabFallback: React.FC = () => (
  <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-10 flex items-center justify-center gap-2.5 text-zinc-400 text-xs">
    <Loader2 className="w-4 h-4 text-indigo-400 animate-spin" />
    <span>Loading Civitai section…</span>
  </div>
);

type CivitaiWorkspaceSubTab =
  | 'upload'
  | 'schedule'
  | 'stats'
  | 'growth'
  | 'buzz'
  | 'insights'
  | 'advisor'
  | 'articles'
  | 'showcase';

const ACTIVE_TAB_STORAGE_KEY = 'couchy.civitai.activeTab';
const PROFILE_RAIL_EXPANDED_STORAGE_KEY = 'couchy.civitai.profileRailExpanded';
const STATS_AUTO_REFRESH_INTERVAL_MS = 60_000;

const WORKSPACE_TABS: Array<{
  id: CivitaiWorkspaceSubTab;
  label: string;
  Icon: React.FC<{ className?: string }>;
}> = [
  { id: 'upload', label: 'Model Upload', Icon: Upload },
  { id: 'articles', label: 'Articles', Icon: FileText },
  { id: 'showcase', label: 'Showcase', Icon: LayoutGrid },
  { id: 'buzz', label: 'Buzz', Icon: Zap },
  { id: 'schedule', label: 'Schedule', Icon: CalendarDays },
  { id: 'growth', label: 'Growth', Icon: TrendingUp },
  { id: 'stats', label: 'Model Stats', Icon: BarChart3 },
  { id: 'insights', label: 'Insights', Icon: Lightbulb },
  { id: 'advisor', label: 'Advisor', Icon: Bot },
];

function readInitialTab(): CivitaiWorkspaceSubTab {
  try {
    const saved = window.localStorage.getItem(ACTIVE_TAB_STORAGE_KEY);
    if (
      saved === 'upload' ||
      saved === 'schedule' ||
      saved === 'stats' ||
      saved === 'growth' ||
      saved === 'buzz' ||
      saved === 'insights' ||
      saved === 'advisor' ||
      saved === 'articles' ||
      saved === 'showcase'
    ) {
      return saved;
    }
  } catch {
    // ignore storage access errors
  }
  return 'upload';
}

function readInitialProfileRailExpanded(): boolean {
  try {
    return window.localStorage.getItem(PROFILE_RAIL_EXPANDED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

interface CivitaiWorkspaceViewProps {
  characters: CharacterProfile[];
  onOpenCharacter: (characterId: number) => void;
  onOpenCharactersTab: () => void;
  activeUploadJob?: CivitaiModelUploadJob | null;
  onUploadStarted?: (job: CivitaiModelUploadJob, isRetry?: boolean) => void;
  onUploadJobUpdated?: (job: CivitaiModelUploadJob) => void;
  onClearUploadJob?: () => void;
  onPushToast?: (text: string, type?: AppToastMessage['type']) => void;
  focusUploadToken?: number;
  scheduleFocusTarget?: CivitaiScheduleFocusTarget | null;
}

/**
 * Top-level Civitai workspace tab laid out as a narrow sticky left creator profile rail
 * paired with a right tabbed workspace (Model Upload, Schedule, Model Stats, Growth, Articles).
 */
export const CivitaiWorkspaceView: React.FC<CivitaiWorkspaceViewProps> = ({
  characters,
  onOpenCharacter,
  onOpenCharactersTab: _onOpenCharactersTab,
  activeUploadJob,
  onUploadStarted,
  onUploadJobUpdated,
  onClearUploadJob,
  onPushToast,
  focusUploadToken = 0,
  scheduleFocusTarget = null,
}) => {
  const initialTab: CivitaiWorkspaceSubTab =
    scheduleFocusTarget && scheduleFocusTarget.token > 0
      ? 'schedule'
      : focusUploadToken > 0
      ? 'upload'
      : readInitialTab();
  const [activeTab, setActiveTab] = useState<CivitaiWorkspaceSubTab>(initialTab);
  // Mount each sub-tab only when first visited, then keep it mounted so drafts/forms persist
  const [visitedTabs, setVisitedTabs] = useState<Set<CivitaiWorkspaceSubTab>>(
    () => new Set([initialTab])
  );
  const [profile, setProfile] = useState<CivitaiUserProfileResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [avatarFailed, setAvatarFailed] = useState<boolean>(false);
  const [coverFailed, setCoverFailed] = useState<boolean>(false);
  const [performanceRefreshToken, setPerformanceRefreshToken] = useState<number>(0);
  const [silentStatsRefreshToken, setSilentStatsRefreshToken] = useState<number>(0);
  const [scheduledDrafts, setScheduledDrafts] = useState<CivitaiDraftModelItem[]>([]);
  const [scheduledImages, setScheduledImages] = useState<CivitaiScheduledImagePostItem[]>([]);
  const [pastScheduledEvents, setPastScheduledEvents] = useState<CivitaiPastScheduledEventItem[]>([]);
  const [showcaseSchedules, setShowcaseSchedules] = useState<CivitaiShowcaseScheduleRecord[]>([]);
  const [isLoadingDrafts, setIsLoadingDrafts] = useState<boolean>(true);
  const [draftsError, setDraftsError] = useState<string | null>(null);
  const [pendingEditTarget, setPendingEditTarget] = useState<{
    modelId: number;
    versionId: number | null;
    token: number;
  } | null>(null);

  const [isProfileExpanded, setIsProfileExpanded] = useState<boolean>(readInitialProfileRailExpanded);
  const rightScrollRef = useRef<HTMLDivElement | null>(null);

  const toggleProfileRail = useCallback(() => {
    setIsProfileExpanded((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(PROFILE_RAIL_EXPANDED_STORAGE_KEY, String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  const selectTab = useCallback((tab: CivitaiWorkspaceSubTab) => {
    setActiveTab(tab);
    setVisitedTabs((prev) => {
      if (prev.has(tab)) return prev;
      const next = new Set(prev);
      next.add(tab);
      return next;
    });
    rightScrollRef.current?.scrollTo({ top: 0 });
    try {
      window.localStorage.setItem(ACTIVE_TAB_STORAGE_KEY, tab);
    } catch {
      // ignore storage errors
    }
  }, []);

  const handleEditModelFromSchedule = useCallback(
    (modelId: number, versionId?: number | null) => {
      setPendingEditTarget((prev) => ({
        modelId,
        versionId: versionId ?? null,
        token: (prev?.token ?? 0) + 1,
      }));
      selectTab('upload');
    },
    [selectTab]
  );

  // Jump directly to Model Upload when user clicks the active upload indicator in the top header
  useEffect(() => {
    if (focusUploadToken > 0) {
      selectTab('upload');
    }
  }, [focusUploadToken, selectTab]);

  const loadShowcaseSchedules = useCallback(async () => {
    try {
      const res = await api.listCivitaiShowcaseSchedules();
      setShowcaseSchedules(res.items ?? []);
    } catch {
      // Ignore if showcase schedules fail independently
    }
  }, []);

  // Shared drafts fetch feeds the always-visible sidebar Release Calendar and the Model Upload tab
  const loadDrafts = useCallback(async () => {
    setIsLoadingDrafts(true);
    setDraftsError(null);
    invalidateCivitaiScheduleCache();
    void loadShowcaseSchedules();
    try {
      const data = await api.listCivitaiDraftAndScheduledModels();
      setScheduledDrafts(data.items);
      setScheduledImages(data.scheduledImages ?? []);
      setPastScheduledEvents(data.pastScheduledEvents ?? []);
    } catch (err: unknown) {
      setDraftsError(getErrorMessage(err, 'Failed to load Civitai drafts and scheduled releases.'));
      // Still load locally scheduled Civitai image posts even if remote drafts fail
      try {
        const localRes = await api.listCivitaiScheduledImagePosts();
        setScheduledImages(localRes.items);
        setPastScheduledEvents(localRes.pastScheduledEvents ?? []);
      } catch {
        // Ignore secondary local fallback failure
      }
    } finally {
      setIsLoadingDrafts(false);
    }
  }, [loadShowcaseSchedules]);

  useEffect(() => {
    return subscribeCivitaiShowcaseSchedulesChanged(() => {
      void loadShowcaseSchedules();
    });
  }, [loadShowcaseSchedules]);

  // Jump directly to Schedule tab and refresh scheduled items when launched from the Metadata Inspector
  useEffect(() => {
    if (scheduleFocusTarget && scheduleFocusTarget.token > 0) {
      selectTab('schedule');
      void loadDrafts();
    }
  }, [scheduleFocusTarget?.token, selectTab, loadDrafts]);

  const loadProfile = useCallback(async (forceRefresh = false, options?: { silent?: boolean }) => {
    const silent = Boolean(options?.silent);
    if (!silent) {
      if (forceRefresh) {
        setIsRefreshing(true);
        setPerformanceRefreshToken((t) => t + 1);
        void loadDrafts();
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
    } catch (err: unknown) {
      if (!silent) {
        setLoadError(getErrorMessage(err, 'Failed to load Civitai profile.'));
      }
    } finally {
      if (!silent) {
        setIsLoading(false);
        setIsRefreshing(false);
      }
    }
  }, [loadDrafts]);

  useEffect(() => {
    void loadProfile(false);
    void loadDrafts();
  }, [loadProfile, loadDrafts]);

  // Silently refresh visited stats views & cached profile snapshot once per minute while visible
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
    <div className="w-full px-5 py-4 lg:py-0 max-w-[1440px] mx-auto text-xs lg:flex-1 lg:min-h-0 lg:flex lg:flex-col">
      {/* Static Centered Civitai Sub-Tab Navigation spanning above both columns */}
      <div className="shrink-0 flex justify-center pb-4 lg:pt-4 lg:pb-3.5">
        <div
          role="tablist"
          aria-label="Civitai workspace sections"
          className="inline-flex max-w-full overflow-x-auto items-center gap-1 p-1 rounded-xl bg-zinc-900 border border-zinc-800"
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
      </div>

      {/* Mobile / tablet toggle for creator profile panel */}
      <button
        type="button"
        onClick={toggleProfileRail}
        aria-expanded={isProfileExpanded}
        className="lg:hidden mb-3 w-full inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg border border-sky-400/45 bg-sky-950/25 text-sky-300 hover:bg-sky-950/45 transition-colors cursor-pointer text-xs font-medium"
      >
        {isProfileExpanded ? (
          <>
            <ChevronUp className="w-3.5 h-3.5" />
            <span>Hide Creator Profile</span>
          </>
        ) : (
          <>
            <ChevronDown className="w-3.5 h-3.5" />
            <span>Show Creator Profile</span>
          </>
        )}
      </button>

      <div
        className={`grid grid-cols-1 gap-4 lg:gap-3 items-start lg:items-stretch lg:flex-1 lg:min-h-0 ${
          isProfileExpanded
            ? 'lg:grid-cols-[310px_20px_minmax(0,1fr)] xl:grid-cols-[336px_20px_minmax(0,1fr)]'
            : 'lg:grid-cols-[20px_minmax(0,1fr)]'
        }`}
      >
        {/* Left Rail: Collapsible independently scrollable Creator Profile, Stats, Badges, Leaderboard, and Calendar */}
        {isProfileExpanded && (
          <div className="lg:h-full lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:pt-0.5 lg:pb-28 lg:pr-1.5 [scrollbar-gutter:stable]">
            <CivitaiProfileSidebar
              profile={profile}
              scheduledDrafts={scheduledDrafts}
              scheduledImages={scheduledImages}
              isLoadingDrafts={isLoadingDrafts}
              isLoading={isLoading}
              isRefreshing={isRefreshing}
              loadError={loadError}
              avatarFailed={avatarFailed}
              coverFailed={coverFailed}
              onAvatarError={() => setAvatarFailed(true)}
              onCoverError={() => setCoverFailed(true)}
              onRefresh={() => void loadProfile(true)}
              onOpenFullCalendar={() => selectTab('schedule')}
            />
          </div>
        )}

        {/* Desktop light-blue vertical collapse/expand rail handle */}
        <button
          type="button"
          onClick={toggleProfileRail}
          aria-expanded={isProfileExpanded}
          aria-label={isProfileExpanded ? 'Collapse creator profile panel' : 'Expand creator profile panel'}
          title={isProfileExpanded ? 'Collapse creator profile' : 'Expand creator profile'}
          className="hidden lg:flex relative h-full min-h-0 w-5 items-center justify-center group cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 rounded"
        >
          <span
            aria-hidden="true"
            className="absolute inset-y-2 left-1/2 -translate-x-1/2 w-[2px] rounded-full bg-sky-400/55 group-hover:bg-sky-300/90 transition-colors"
          />
          <span className="relative z-10 flex items-center justify-center w-5 h-9 rounded-full bg-zinc-950 border border-sky-400/80 group-hover:border-sky-300 group-hover:bg-sky-950/90 text-sky-300 shadow-sm shadow-sky-950/60 transition-colors">
            {isProfileExpanded ? (
              <ChevronLeft className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
          </span>
        </button>

        {/* Right Workspace: Independently scrollable utility content aligned with left rail */}
        <div
          ref={rightScrollRef}
          className="min-w-0 lg:h-full lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:pt-0.5 lg:pr-1.5 lg:pb-28 [scrollbar-gutter:stable]"
        >
            {/* Mount each sub-tab lazily on first visit, then keep alive via CSS hidden so drafts persist */}
            {visitedTabs.has('upload') && (
              <div className={activeTab === 'upload' ? 'block' : 'hidden'}>
                <Suspense fallback={<CivitaiSubTabFallback />}>
                  <CivitaiModelUploaderSection
                    characters={characters}
                    onRefreshWorkspaceProfile={() => void loadProfile(true)}
                    drafts={scheduledDrafts}
                    scheduledImages={scheduledImages}
                    isLoadingDrafts={isLoadingDrafts}
                    draftsError={draftsError}
                    onRefreshDrafts={loadDrafts}
                    activeUploadJob={activeUploadJob}
                    onUploadStarted={onUploadStarted}
                    onUploadJobUpdated={onUploadJobUpdated}
                    onClearUploadJob={onClearUploadJob}
                    onPushToast={onPushToast}
                    focusUploadToken={focusUploadToken}
                    pendingEditTarget={pendingEditTarget}
                  />
                </Suspense>
              </div>
            )}

            {visitedTabs.has('schedule') && (
              <div className={activeTab === 'schedule' ? 'block' : 'hidden'}>
                <Suspense fallback={<CivitaiSubTabFallback />}>
                  <CivitaiFullScheduleTab
                    drafts={scheduledDrafts}
                    scheduledImages={scheduledImages}
                    pastScheduledEvents={pastScheduledEvents}
                    showcaseSchedules={showcaseSchedules}
                    isLoading={isLoadingDrafts}
                    focusTarget={scheduleFocusTarget}
                    onRefreshDrafts={loadDrafts}
                    onEditModel={handleEditModelFromSchedule}
                    onOpenShowcaseTab={() => selectTab('showcase')}
                    onPushToast={onPushToast}
                  />
                </Suspense>
              </div>
            )}

            {visitedTabs.has('stats') && (
              <div className={activeTab === 'stats' ? 'block' : 'hidden'}>
                <Suspense fallback={<CivitaiSubTabFallback />}>
                  <CivitaiUploadedModelsPerformanceSection
                    characters={characters}
                    refreshToken={performanceRefreshToken}
                    silentRefreshToken={silentStatsRefreshToken}
                    onOpenCharacter={onOpenCharacter}
                    onPushToast={onPushToast}
                  />
                </Suspense>
              </div>
            )}

            {visitedTabs.has('growth') && (
              <div className={activeTab === 'growth' ? 'block' : 'hidden'}>
                <Suspense fallback={<CivitaiSubTabFallback />}>
                  <CivitaiGrowthSection
                    refreshToken={performanceRefreshToken}
                    silentRefreshToken={silentStatsRefreshToken}
                  />
                </Suspense>
              </div>
            )}

            {visitedTabs.has('buzz') && (
              <div className={activeTab === 'buzz' ? 'block' : 'hidden'}>
                <Suspense fallback={<CivitaiSubTabFallback />}>
                  <CivitaiBuzzTab
                    refreshToken={performanceRefreshToken}
                    silentRefreshToken={silentStatsRefreshToken}
                    onPushToast={onPushToast}
                  />
                </Suspense>
              </div>
            )}

            {visitedTabs.has('insights') && (
              <div className={activeTab === 'insights' ? 'block' : 'hidden'}>
                <Suspense fallback={<CivitaiSubTabFallback />}>
                  <CivitaiInsightsTab
                    refreshToken={performanceRefreshToken}
                    silentRefreshToken={silentStatsRefreshToken}
                  />
                </Suspense>
              </div>
            )}

            {visitedTabs.has('advisor') && (
              <div className={activeTab === 'advisor' ? 'block' : 'hidden'}>
                <Suspense fallback={<CivitaiSubTabFallback />}>
                  <CivitaiAdvisorTab refreshToken={performanceRefreshToken} />
                </Suspense>
              </div>
            )}

            {visitedTabs.has('articles') && (
              <div className={activeTab === 'articles' ? 'block' : 'hidden'}>
                <Suspense fallback={<CivitaiSubTabFallback />}>
                  <CivitaiArticlesSection characters={characters} onPushToast={onPushToast} />
                </Suspense>
              </div>
            )}

            {visitedTabs.has('showcase') && (
              <div className={activeTab === 'showcase' ? 'block' : 'hidden'}>
                <Suspense fallback={<CivitaiSubTabFallback />}>
                  <CivitaiShowcaseManagerTab
                    onPushToast={onPushToast}
                    onOpenScheduleTab={() => selectTab('schedule')}
                  />
                </Suspense>
              </div>
            )}
        </div>
      </div>
    </div>
  );
};
