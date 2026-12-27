import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api/client.ts';
import type { CivitaiUserProfileResponse } from '../../shared/apiTypes.ts';
import type {
  CivitaiDraftModelItem,
  CivitaiPastScheduledEventItem,
  CivitaiScheduledImagePostItem,
} from '../../shared/civitaiUploadTypes.ts';
import type { CivitaiShowcaseScheduleRecord } from '../../shared/civitaiShowcaseTypes.ts';
import type { CivitaiAdvisorArticleDraft } from '../../shared/civitaiAnalyticsBriefTypes.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';
import { invalidateCivitaiScheduleCache } from './schedule/useCivitaiScheduleData.ts';
import { subscribeCivitaiShowcaseSchedulesChanged } from './showcase/civitaiShowcaseCache.ts';
import type { CivitaiScheduleFocusTarget } from './schedule/civitaiScheduleCalendarUtils.ts';
import {
  isCivitaiWorkspaceSubTab,
  type CivitaiWorkspaceSubTab,
} from './CivitaiWorkspaceTabBar.tsx';

const ACTIVE_TAB_STORAGE_KEY = 'couchy.civitai.activeTab';
const PROFILE_RAIL_EXPANDED_STORAGE_KEY = 'couchy.civitai.profileRailExpanded';
const STATS_AUTO_REFRESH_INTERVAL_MS = 60_000;

function readInitialTab(): CivitaiWorkspaceSubTab {
  try {
    const saved = window.localStorage.getItem(ACTIVE_TAB_STORAGE_KEY);
    if (isCivitaiWorkspaceSubTab(saved)) return saved;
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

interface UseCivitaiWorkspaceStateOptions {
  focusUploadToken: number;
  scheduleFocusTarget: CivitaiScheduleFocusTarget | null;
  onTabSelected?: () => void;
}

/**
 * Coordinates Civitai workspace tab navigation, persistent profile rail toggle,
 * shared creator profile + drafts/schedule loading, deep-link routing, and 60s silent refresh.
 */
export function useCivitaiWorkspaceState({
  focusUploadToken,
  scheduleFocusTarget,
  onTabSelected,
}: UseCivitaiWorkspaceStateOptions) {
  const initialTab: CivitaiWorkspaceSubTab =
    scheduleFocusTarget && scheduleFocusTarget.token > 0
      ? 'schedule'
      : focusUploadToken > 0
        ? 'upload'
        : readInitialTab();

  const [activeTab, setActiveTab] = useState<CivitaiWorkspaceSubTab>(initialTab);
  // Mount each sub-tab only when first visited, then keep alive so drafts/forms persist
  const [visitedTabs, setVisitedTabs] = useState<Set<CivitaiWorkspaceSubTab>>(
    () => new Set([initialTab])
  );
  const [isProfileExpanded, setIsProfileExpanded] = useState<boolean>(
    readInitialProfileRailExpanded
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
  const [pastScheduledEvents, setPastScheduledEvents] = useState<CivitaiPastScheduledEventItem[]>(
    []
  );
  const [showcaseSchedules, setShowcaseSchedules] = useState<CivitaiShowcaseScheduleRecord[]>([]);
  const [isLoadingDrafts, setIsLoadingDrafts] = useState<boolean>(true);
  const [draftsError, setDraftsError] = useState<string | null>(null);
  const [pendingEditTarget, setPendingEditTarget] = useState<{
    modelId: number;
    versionId: number | null;
    token: number;
  } | null>(null);
  const [pendingArticleDraft, setPendingArticleDraft] = useState<{
    draft: CivitaiAdvisorArticleDraft;
    token: number;
  } | null>(null);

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

  const selectTab = useCallback(
    (tab: CivitaiWorkspaceSubTab) => {
      setActiveTab(tab);
      setVisitedTabs((prev) => {
        if (prev.has(tab)) return prev;
        const next = new Set(prev);
        next.add(tab);
        return next;
      });
      onTabSelected?.();
      try {
        window.localStorage.setItem(ACTIVE_TAB_STORAGE_KEY, tab);
      } catch {
        // ignore storage errors
      }
    },
    [onTabSelected]
  );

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

  const handleOpenArticleDraftFromAdvisor = useCallback(
    (draft: CivitaiAdvisorArticleDraft) => {
      setPendingArticleDraft((prev) => ({
        draft,
        token: (prev?.token ?? 0) + 1,
      }));
      selectTab('articles');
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

  // Shared drafts fetch feeds both the sidebar Release Calendar and the Model Upload/Schedule tabs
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

  // Jump directly to Schedule tab and refresh scheduled items when launched from Metadata Inspector
  useEffect(() => {
    if (scheduleFocusTarget && scheduleFocusTarget.token > 0) {
      selectTab('schedule');
      void loadDrafts();
    }
  }, [scheduleFocusTarget?.token, selectTab, loadDrafts]);

  const loadProfile = useCallback(
    async (forceRefresh = false, options?: { silent?: boolean }) => {
      const silent = Boolean(options?.silent);
      if (!silent) {
        if (forceRefresh) {
          setIsRefreshing(true);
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
          // Notify tabs AFTER the refreshed profile snapshot is persisted to SQLite
          if (forceRefresh) {
            setPerformanceRefreshToken((t) => t + 1);
          }
        }
      }
    },
    [loadDrafts]
  );

  useEffect(() => {
    void loadProfile(false);
    void loadDrafts();
  }, [loadProfile, loadDrafts]);

  // Silently refresh cached profile snapshot and active stats views once per minute while visible
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void loadProfile(false, { silent: true }).finally(() => {
        setSilentStatsRefreshToken((t) => t + 1);
      });
    }, STATS_AUTO_REFRESH_INTERVAL_MS);

    return () => {
      window.clearInterval(timer);
    };
  }, [loadProfile]);

  return {
    activeTab,
    visitedTabs,
    selectTab,
    isProfileExpanded,
    toggleProfileRail,
    profile,
    isLoading,
    isRefreshing,
    loadError,
    avatarFailed,
    setAvatarFailed,
    coverFailed,
    setCoverFailed,
    performanceRefreshToken,
    silentStatsRefreshToken,
    scheduledDrafts,
    scheduledImages,
    pastScheduledEvents,
    showcaseSchedules,
    isLoadingDrafts,
    draftsError,
    pendingEditTarget,
    handleEditModelFromSchedule,
    pendingArticleDraft,
    handleOpenArticleDraftFromAdvisor,
    loadProfile,
    loadDrafts,
  };
}
