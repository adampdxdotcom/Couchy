import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Loader2 } from 'lucide-react';
import type { AppToastMessage, CharacterProfile } from '../shared/types.ts';
import type { CivitaiModelUploadJob } from '../shared/civitaiUploadTypes.ts';
import type {
  CivitaiPromoteBatchJob,
  CivitaiPromoteModalPreset,
} from '../shared/civitaiPromoteTypes.ts';
import { api } from '../api/client.ts';
import { lazyNamed } from '../utils/lazyWithRetry.ts';
import { CivitaiProfileSidebar } from './civitai/CivitaiProfileSidebar.tsx';
import { CivitaiWorkspaceTabBar } from './civitai/CivitaiWorkspaceTabBar.tsx';
import { useCivitaiWorkspaceState } from './civitai/useCivitaiWorkspaceState.ts';
import type { CivitaiScheduleFocusTarget } from './civitai/schedule/civitaiScheduleCalendarUtils.ts';
import { CivitaiPromoteModelModal } from './civitai/promote/CivitaiPromoteModelModal.tsx';

const CivitaiModelUploaderSection = lazyNamed(
  () => import('./civitai/upload/CivitaiModelUploaderSection.tsx'),
  'CivitaiModelUploaderSection'
);
const CivitaiFullScheduleTab = lazyNamed(
  () => import('./civitai/schedule/CivitaiFullScheduleTab.tsx'),
  'CivitaiFullScheduleTab'
);
const CivitaiUploadedModelsPerformanceSection = lazyNamed(
  () => import('./civitai/analytics/CivitaiUploadedModelsPerformanceSection.tsx'),
  'CivitaiUploadedModelsPerformanceSection'
);
const CivitaiGrowthSection = lazyNamed(
  () => import('./civitai/analytics/CivitaiGrowthSection.tsx'),
  'CivitaiGrowthSection'
);
const CivitaiInsightsTab = lazyNamed(
  () => import('./civitai/analytics/CivitaiInsightsTab.tsx'),
  'CivitaiInsightsTab'
);
const CivitaiCampaignsTab = lazyNamed(
  () => import('./civitai/campaigns/CivitaiCampaignsTab.tsx'),
  'CivitaiCampaignsTab'
);
const CivitaiAdvisorTab = lazyNamed(
  () => import('./civitai/analytics/CivitaiAdvisorTab.tsx'),
  'CivitaiAdvisorTab'
);
const CivitaiArticlesSection = lazyNamed(
  () => import('./civitai/articles/CivitaiArticlesSection.tsx'),
  'CivitaiArticlesSection'
);
const CivitaiBuzzTab = lazyNamed(
  () => import('./civitai/buzz/CivitaiBuzzTab.tsx'),
  'CivitaiBuzzTab'
);
const CivitaiShowcaseManagerTab = lazyNamed(
  () => import('./civitai/showcase/CivitaiShowcaseManagerTab.tsx'),
  'CivitaiShowcaseManagerTab'
);

const CivitaiSubTabFallback: React.FC = () => (
  <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-10 flex items-center justify-center gap-2.5 text-zinc-400 text-xs">
    <Loader2 className="w-4 h-4 text-indigo-400 animate-spin" />
    <span>Loading Civitai section…</span>
  </div>
);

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
 * Top-level Civitai workspace layout: centered sub-tab bar above a collapsible
 * sticky creator profile rail paired with a lazily-mounted sub-tab viewport.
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
  const rightScrollRef = useRef<HTMLDivElement | null>(null);
  const handleScrollTop = useCallback(() => {
    rightScrollRef.current?.scrollTo({ top: 0 });
  }, []);

  const ws = useCivitaiWorkspaceState({
    focusUploadToken,
    scheduleFocusTarget,
    onTabSelected: handleScrollTop,
  });

  const [promoteModalOpen, setPromoteModalOpen] = useState(false);
  const [promotePreset, setPromotePreset] = useState<CivitaiPromoteModalPreset | null>(null);
  const [activePromoteJob, setActivePromoteJob] = useState<CivitaiPromoteBatchJob | null>(null);

  // Recover any running background Promote Model batch job on workspace mount
  useEffect(() => {
    let mounted = true;
    void api
      .listCivitaiPromoteJobs()
      .then((res) => {
        if (mounted && res.activeJob) {
          setActivePromoteJob(res.activeJob);
        }
      })
      .catch(() => {
        // ignore startup check error
      });
    return () => {
      mounted = false;
    };
  }, []);

  // Poll active background Promote job lightly when modal is closed so toolbar badge stays live
  useEffect(() => {
    if (promoteModalOpen || !activePromoteJob || activePromoteJob.status !== 'running') return;
    const jobId = activePromoteJob.jobId;
    const timer = window.setInterval(async () => {
      try {
        const res = await api.getCivitaiPromoteJob(jobId);
        setActivePromoteJob(res.job);
        if (res.job.status !== 'running') {
          void ws.loadDrafts();
          onPushToast?.(
            `Promote Model batch finished: ${res.job.scheduledCount}/${res.job.totalPosts} scheduled.`,
            res.job.failedCount > 0 ? 'warning' : 'success'
          );
        }
      } catch {
        // ignore transient poll error
      }
    }, 3000);
    return () => window.clearInterval(timer);
  }, [promoteModalOpen, activePromoteJob?.jobId, activePromoteJob?.status, ws.loadDrafts, onPushToast]);

  const handleOpenPromoteModel = useCallback((preset?: CivitaiPromoteModalPreset | null) => {
    setPromotePreset(preset ?? null);
    setPromoteModalOpen(true);
  }, []);

  return (
    <div className="w-full px-5 py-4 lg:py-0 max-w-[1440px] mx-auto text-xs lg:flex-1 lg:min-h-0 lg:flex lg:flex-col">
      <CivitaiWorkspaceTabBar activeTab={ws.activeTab} onSelectTab={ws.selectTab} />

      {/* Mobile / tablet toggle for creator profile panel */}
      <button
        type="button"
        onClick={ws.toggleProfileRail}
        aria-expanded={ws.isProfileExpanded}
        className="lg:hidden mb-3 w-full inline-flex items-center justify-center gap-1.5 py-1.5 px-3 rounded-lg border border-sky-400/45 bg-sky-950/25 text-sky-300 hover:bg-sky-950/45 transition-colors cursor-pointer text-xs font-medium"
      >
        {ws.isProfileExpanded ? (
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
          ws.isProfileExpanded
            ? 'lg:grid-cols-[310px_20px_minmax(0,1fr)] xl:grid-cols-[336px_20px_minmax(0,1fr)]'
            : 'lg:grid-cols-[20px_minmax(0,1fr)]'
        }`}
      >
        {/* Left Rail: Collapsible independently scrollable Creator Profile */}
        {ws.isProfileExpanded && (
          <div className="lg:h-full lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:pt-0.5 lg:pb-28 lg:pr-1.5 [scrollbar-gutter:stable]">
            <CivitaiProfileSidebar
              profile={ws.profile}
              scheduledDrafts={ws.scheduledDrafts}
              scheduledImages={ws.scheduledImages}
              isLoadingDrafts={ws.isLoadingDrafts}
              isLoading={ws.isLoading}
              isRefreshing={ws.isRefreshing}
              loadError={ws.loadError}
              avatarFailed={ws.avatarFailed}
              coverFailed={ws.coverFailed}
              onAvatarError={() => ws.setAvatarFailed(true)}
              onCoverError={() => ws.setCoverFailed(true)}
              onRefresh={() => void ws.loadProfile(true)}
              onOpenFullCalendar={() => ws.selectTab('schedule')}
            />
          </div>
        )}

        {/* Desktop light-blue vertical collapse/expand rail handle */}
        <button
          type="button"
          onClick={ws.toggleProfileRail}
          aria-expanded={ws.isProfileExpanded}
          aria-label={
            ws.isProfileExpanded ? 'Collapse creator profile panel' : 'Expand creator profile panel'
          }
          title={ws.isProfileExpanded ? 'Collapse creator profile' : 'Expand creator profile'}
          className="hidden lg:flex relative h-full min-h-0 w-5 items-center justify-center group cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 rounded"
        >
          <span
            aria-hidden="true"
            className="absolute inset-y-2 left-1/2 -translate-x-1/2 w-[2px] rounded-full bg-sky-400/55 group-hover:bg-sky-300/90 transition-colors"
          />
          <span className="relative z-10 flex items-center justify-center w-5 h-9 rounded-full bg-zinc-950 border border-sky-400/80 group-hover:border-sky-300 group-hover:bg-sky-950/90 text-sky-300 shadow-sm shadow-sky-950/60 transition-colors">
            {ws.isProfileExpanded ? (
              <ChevronLeft className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
          </span>
        </button>

        {/* Right Workspace: Independently scrollable sub-tab viewport */}
        <div
          ref={rightScrollRef}
          className="min-w-0 lg:h-full lg:min-h-0 lg:overflow-y-auto lg:overscroll-contain lg:pt-0.5 lg:pr-1.5 lg:pb-28 [scrollbar-gutter:stable]"
        >
          {/* Mount each sub-tab lazily on first visit, then keep alive via CSS hidden so drafts persist */}
          {ws.visitedTabs.has('upload') && (
            <div className={ws.activeTab === 'upload' ? 'block' : 'hidden'}>
              <Suspense fallback={<CivitaiSubTabFallback />}>
                <CivitaiModelUploaderSection
                  characters={characters}
                  onRefreshWorkspaceProfile={() => void ws.loadProfile(true)}
                  drafts={ws.scheduledDrafts}
                  scheduledImages={ws.scheduledImages}
                  isLoadingDrafts={ws.isLoadingDrafts}
                  draftsError={ws.draftsError}
                  onRefreshDrafts={ws.loadDrafts}
                  activeUploadJob={activeUploadJob}
                  onUploadStarted={onUploadStarted}
                  onUploadJobUpdated={onUploadJobUpdated}
                  onClearUploadJob={onClearUploadJob}
                  onPushToast={onPushToast}
                  focusUploadToken={focusUploadToken}
                  pendingEditTarget={ws.pendingEditTarget}
                />
              </Suspense>
            </div>
          )}

          {ws.visitedTabs.has('schedule') && (
            <div className={ws.activeTab === 'schedule' ? 'block' : 'hidden'}>
              <Suspense fallback={<CivitaiSubTabFallback />}>
                <CivitaiFullScheduleTab
                  drafts={ws.scheduledDrafts}
                  scheduledImages={ws.scheduledImages}
                  pastScheduledEvents={ws.pastScheduledEvents}
                  showcaseSchedules={ws.showcaseSchedules}
                  isLoading={ws.isLoadingDrafts}
                  focusTarget={scheduleFocusTarget}
                  onRefreshDrafts={ws.loadDrafts}
                  onEditModel={ws.handleEditModelFromSchedule}
                  onOpenShowcaseTab={() => ws.selectTab('showcase')}
                  onOpenPromoteModel={() => handleOpenPromoteModel(null)}
                  activePromoteJob={activePromoteJob}
                  onPushToast={onPushToast}
                />
              </Suspense>
            </div>
          )}

          {ws.visitedTabs.has('stats') && (
            <div className={ws.activeTab === 'stats' ? 'block' : 'hidden'}>
              <Suspense fallback={<CivitaiSubTabFallback />}>
                <CivitaiUploadedModelsPerformanceSection
                  characters={characters}
                  isActive={ws.activeTab === 'stats'}
                  refreshToken={ws.performanceRefreshToken}
                  silentRefreshToken={ws.silentStatsRefreshToken}
                  onOpenCharacter={onOpenCharacter}
                  onOpenPromoteModel={handleOpenPromoteModel}
                  onPushToast={onPushToast}
                />
              </Suspense>
            </div>
          )}

          {ws.visitedTabs.has('growth') && (
            <div className={ws.activeTab === 'growth' ? 'block' : 'hidden'}>
              <Suspense fallback={<CivitaiSubTabFallback />}>
                <CivitaiGrowthSection
                  isActive={ws.activeTab === 'growth'}
                  refreshToken={ws.performanceRefreshToken}
                  silentRefreshToken={ws.silentStatsRefreshToken}
                />
              </Suspense>
            </div>
          )}

          {ws.visitedTabs.has('buzz') && (
            <div className={ws.activeTab === 'buzz' ? 'block' : 'hidden'}>
              <Suspense fallback={<CivitaiSubTabFallback />}>
                <CivitaiBuzzTab
                  isActive={ws.activeTab === 'buzz'}
                  refreshToken={ws.performanceRefreshToken}
                  silentRefreshToken={ws.silentStatsRefreshToken}
                  onPushToast={onPushToast}
                />
              </Suspense>
            </div>
          )}

          {ws.visitedTabs.has('insights') && (
            <div className={ws.activeTab === 'insights' ? 'block' : 'hidden'}>
              <Suspense fallback={<CivitaiSubTabFallback />}>
                <CivitaiInsightsTab
                  isActive={ws.activeTab === 'insights'}
                  refreshToken={ws.performanceRefreshToken}
                  silentRefreshToken={ws.silentStatsRefreshToken}
                />
              </Suspense>
            </div>
          )}

          {ws.visitedTabs.has('campaigns') && (
            <div className={ws.activeTab === 'campaigns' ? 'block' : 'hidden'}>
              <Suspense fallback={<CivitaiSubTabFallback />}>
                <CivitaiCampaignsTab
                  isActive={ws.activeTab === 'campaigns'}
                  refreshToken={ws.performanceRefreshToken}
                  silentRefreshToken={ws.silentStatsRefreshToken}
                  onNavigateTab={ws.selectTab}
                  onOpenPromoteModel={handleOpenPromoteModel}
                  onTelemetrySynced={() => void ws.loadProfile(false, { silent: true })}
                  onPushToast={onPushToast}
                />
              </Suspense>
            </div>
          )}

          {ws.visitedTabs.has('advisor') && (
            <div className={ws.activeTab === 'advisor' ? 'block' : 'hidden'}>
              <Suspense fallback={<CivitaiSubTabFallback />}>
                <CivitaiAdvisorTab
                  isActive={ws.activeTab === 'advisor'}
                  refreshToken={ws.performanceRefreshToken}
                  onOpenArticleDraft={(draft) => {
                    ws.handleOpenArticleDraftFromAdvisor(draft);
                    onPushToast?.(
                      `Article draft ready in editor (from ${draft.turnsUsed} chat ${
                        draft.turnsUsed === 1 ? 'turn' : 'turns'
                      }) — review and add a cover image before saving.`,
                      'success'
                    );
                  }}
                />
              </Suspense>
            </div>
          )}

          {ws.visitedTabs.has('articles') && (
            <div className={ws.activeTab === 'articles' ? 'block' : 'hidden'}>
              <Suspense fallback={<CivitaiSubTabFallback />}>
                <CivitaiArticlesSection
                  characters={characters}
                  onPushToast={onPushToast}
                  pendingDraft={ws.pendingArticleDraft}
                />
              </Suspense>
            </div>
          )}

          {ws.visitedTabs.has('showcase') && (
            <div className={ws.activeTab === 'showcase' ? 'block' : 'hidden'}>
              <Suspense fallback={<CivitaiSubTabFallback />}>
                <CivitaiShowcaseManagerTab
                  onPushToast={onPushToast}
                  onOpenScheduleTab={() => ws.selectTab('schedule')}
                />
              </Suspense>
            </div>
          )}
        </div>
      </div>

      <CivitaiPromoteModelModal
        isOpen={promoteModalOpen}
        preset={promotePreset}
        activeJob={activePromoteJob}
        onJobUpdated={setActivePromoteJob}
        onBatchCompleted={() => {
          void ws.loadDrafts();
        }}
        onClose={() => setPromoteModalOpen(false)}
        onPushToast={onPushToast}
      />
    </div>
  );
};
