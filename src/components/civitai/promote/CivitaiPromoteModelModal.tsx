import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CalendarPlus, Loader2, X } from 'lucide-react';
import { api } from '../../../api/client.ts';
import type { AppToastMessage } from '../../../shared/types.ts';
import type { CivitaiDomain } from '../../../shared/apiCivitaiShareTypes.ts';
import type {
  CivitaiPromoteBatchJob,
  CivitaiPromoteCadenceMode,
  CivitaiPromoteModalPreset,
  CivitaiPromotePoolResponse,
} from '../../../shared/civitaiPromoteTypes.ts';
import {
  buildPromoteDripSlots,
  formatLocalYmd,
  shuffleImageIds,
} from '../../../shared/civitaiPromoteScheduler.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';
import { CivitaiPromoteImagePoolSection } from './CivitaiPromoteImagePoolSection.tsx';
import { CivitaiPromoteCadenceSection } from './CivitaiPromoteCadenceSection.tsx';
import { CivitaiPromotePreviewPane } from './CivitaiPromotePreviewPane.tsx';

interface CivitaiPromoteModelModalProps {
  isOpen: boolean;
  preset: CivitaiPromoteModalPreset | null;
  activeJob: CivitaiPromoteBatchJob | null;
  onJobUpdated: (job: CivitaiPromoteBatchJob | null) => void;
  onBatchCompleted: () => void;
  onClose: () => void;
  onPushToast?: (text: string, type?: AppToastMessage['type']) => void;
}

function getDefaultStartDate(): string {
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  return formatLocalYmd(tomorrow);
}

/**
 * Wide two-column Batch Promote Model (Drip Scheduler) modal.
 * Pre-selects unshared 4★–5★ images linked to a model version, groups 4 per post by default,
 * schedules upfront onto Civitai, and keeps flagged posts safely as private Drafts.
 */
export const CivitaiPromoteModelModal: React.FC<CivitaiPromoteModelModalProps> = ({
  isOpen,
  preset,
  activeJob,
  onJobUpdated,
  onBatchCompleted,
  onClose,
  onPushToast,
}) => {
  const [pool, setPool] = useState<CivitaiPromotePoolResponse | null>(null);
  const [isLoadingPool, setIsLoadingPool] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [selectedModelVersionId, setSelectedModelVersionId] = useState<number | null>(null);
  const [minRating, setMinRating] = useState<number>(4);
  const [unsharedOnly, setUnsharedOnly] = useState<boolean>(true);
  const [selectedImageIds, setSelectedImageIds] = useState<number[]>([]);

  // Grouping & post defaults (4 images per post default per user preference)
  const [imagesPerPost, setImagesPerPost] = useState<number>(4);
  const [targetDomain, setTargetDomain] = useState<CivitaiDomain>('civitai.com');
  const [titleTemplate, setTitleTemplate] = useState<string>('{model} — Set {n}');
  const [detail, setDetail] = useState<string>('');
  const [tagsInput, setTagsInput] = useState<string>('');

  // Drip cadence
  const [startDate, setStartDate] = useState<string>(getDefaultStartDate);
  const [timeOfDay, setTimeOfDay] = useState<string>('18:00');
  const [cadenceMode, setCadenceMode] = useState<CivitaiPromoteCadenceMode>('interval');
  const [intervalDays, setIntervalDays] = useState<number>(2);
  const [weekdays, setWeekdays] = useState<number[]>([1, 3, 5]);
  const [maxPostsPerDay, setMaxPostsPerDay] = useState<number>(1);
  const [skipOccupiedDays, setSkipOccupiedDays] = useState<boolean>(false);

  const [isStarting, setIsStarting] = useState(false);
  const [isCancelling, setIsCancelling] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [viewJob, setViewJob] = useState<CivitaiPromoteBatchJob | null>(null);

  const completedNotifiedRef = useRef<string | null>(null);

  // Sync running job into the modal when opened while a batch is active
  useEffect(() => {
    if (isOpen && activeJob && activeJob.status === 'running') {
      setViewJob(activeJob);
    }
  }, [isOpen, activeJob]);

  // Reset contextual preset values whenever the modal opens fresh
  useEffect(() => {
    if (!isOpen) return;
    setSubmitError(null);
    setMinRating(4);
    setUnsharedOnly(true);
    setImagesPerPost(4);
    setStartDate(getDefaultStartDate());
    if (preset?.targetDomain) {
      setTargetDomain(preset.targetDomain);
    }
    if (preset?.preferredWeekdays && preset.preferredWeekdays.length > 0) {
      setCadenceMode('weekdays');
      setWeekdays(preset.preferredWeekdays);
    }
    if (preset?.modelVersionId) {
      setSelectedModelVersionId(preset.modelVersionId);
    } else {
      setSelectedModelVersionId(null);
    }
    if (!activeJob || activeJob.status !== 'running') {
      setViewJob(null);
    }
  }, [isOpen, preset]);

  const fetchPool = useCallback(
    async (opts: {
      modelVersionId?: number | null;
      civitaiModelId?: string | null;
      rating: number;
      unshared: boolean;
    }) => {
      setIsLoadingPool(true);
      setLoadError(null);
      try {
        const res = await api.getCivitaiPromotePool({
          modelVersionId: opts.modelVersionId,
          civitaiModelId: opts.civitaiModelId,
          minRating: opts.rating,
          unsharedOnly: opts.unshared,
        });
        setPool(res);
        setSelectedModelVersionId(res.selectedModelVersionId);
        // Pre-select all eligible images in rating-first order
        setSelectedImageIds(res.candidates.filter((c) => c.eligible).map((c) => c.imageId));

        const chosenModel = res.models.find((m) => m.modelVersionId === res.selectedModelVersionId);
        if (chosenModel && !preset?.targetDomain) {
          setTargetDomain(chosenModel.recommendedDomain);
        }
        if (res.peakWeekdays.length > 0 && (!preset?.preferredWeekdays || preset.preferredWeekdays.length === 0)) {
          setWeekdays(res.peakWeekdays);
        }
      } catch (err: unknown) {
        setLoadError(getErrorMessage(err, 'Failed to load model image pool.'));
      } finally {
        setIsLoadingPool(false);
      }
    },
    [preset]
  );

  // Load candidate pool when modal opens or model/filter changes
  useEffect(() => {
    if (!isOpen) return;
    void fetchPool({
      modelVersionId: selectedModelVersionId,
      civitaiModelId: selectedModelVersionId ? null : preset?.civitaiModelId ?? null,
      rating: minRating,
      unshared: unsharedOnly,
    });
  }, [isOpen, selectedModelVersionId, minRating, unsharedOnly, preset?.civitaiModelId, fetchPool]);

  // Poll active batch job every 1.5s until terminal state
  useEffect(() => {
    if (!viewJob || viewJob.status !== 'running') return;
    const jobId = viewJob.jobId;
    const timer = window.setInterval(async () => {
      try {
        const res = await api.getCivitaiPromoteJob(jobId);
        setViewJob(res.job);
        onJobUpdated(res.job);
        if (res.job.status !== 'running' && completedNotifiedRef.current !== jobId) {
          completedNotifiedRef.current = jobId;
          onBatchCompleted();
          const summary =
            res.job.draftFallbackCount > 0
              ? `Scheduled ${res.job.scheduledCount} posts (${res.job.draftFallbackCount} kept as Draft).`
              : `Scheduled ${res.job.scheduledCount} of ${res.job.totalPosts} posts on Civitai.`;
          onPushToast?.(summary, res.job.failedCount > 0 ? 'warning' : 'success');
        }
      } catch {
        // Ignore transient poll errors
      }
    }, 1500);
    return () => window.clearInterval(timer);
  }, [viewJob?.jobId, viewJob?.status, onJobUpdated, onBatchCompleted, onPushToast]);

  // Close on Escape
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const selectedModelOption = useMemo(
    () => pool?.models.find((m) => m.modelVersionId === selectedModelVersionId) ?? null,
    [pool, selectedModelVersionId]
  );

  const candidateById = useMemo(
    () => new Map((pool?.candidates ?? []).map((c) => [c.imageId, c])),
    [pool]
  );

  const parsedTags = useMemo(
    () =>
      tagsInput
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean),
    [tagsInput]
  );

  const plannedSlots = useMemo(
    () =>
      buildPromoteDripSlots({
        imageIds: selectedImageIds,
        imagesPerPost,
        startDate,
        timeOfDay,
        cadenceMode,
        intervalDays,
        weekdays,
        maxPostsPerDay,
        skipOccupiedDays,
        occupiedDayKeys: pool?.occupiedDayKeys ?? [],
        titleTemplate,
        modelName: selectedModelOption?.modelName || preset?.modelName || 'Model',
        detail,
        tags: parsedTags,
      }),
    [
      selectedImageIds,
      imagesPerPost,
      startDate,
      timeOfDay,
      cadenceMode,
      intervalDays,
      weekdays,
      maxPostsPerDay,
      skipOccupiedDays,
      pool?.occupiedDayKeys,
      titleTemplate,
      selectedModelOption?.modelName,
      preset?.modelName,
      detail,
      parsedTags,
    ]
  );

  if (!isOpen) return null;

  const isLocked = Boolean(viewJob && viewJob.status === 'running');

  const handleToggleImage = (imageId: number) => {
    setSelectedImageIds((prev) =>
      prev.includes(imageId) ? prev.filter((id) => id !== imageId) : [...prev, imageId]
    );
  };

  const handleToggleWeekday = (dayIdx: number) => {
    setWeekdays((prev) => {
      if (prev.includes(dayIdx)) {
        return prev.length > 1 ? prev.filter((d) => d !== dayIdx) : prev;
      }
      return [...prev, dayIdx].sort((a, b) => a - b);
    });
  };

  const handleStartBatch = async () => {
    if (!selectedModelVersionId || plannedSlots.length === 0) return;
    setIsStarting(true);
    setSubmitError(null);
    completedNotifiedRef.current = null;
    try {
      const res = await api.startCivitaiPromoteJob({
        modelVersionId: selectedModelVersionId,
        modelName: selectedModelOption?.modelName || preset?.modelName || `Model v${selectedModelVersionId}`,
        targetDomain,
        uploadMode: 'original_png',
        posts: plannedSlots.map((slot) => ({
          slotIndex: slot.slotIndex,
          imageIds: slot.imageIds,
          scheduledAt: slot.scheduledAt,
          title: slot.title,
          detail: slot.detail,
          tags: slot.tags,
        })),
      });
      setViewJob(res.job);
      onJobUpdated(res.job);
    } catch (err: unknown) {
      setSubmitError(getErrorMessage(err, 'Could not start Promote Model batch.'));
    } finally {
      setIsStarting(false);
    }
  };

  const handleCancelJob = async () => {
    if (!viewJob) return;
    setIsCancelling(true);
    try {
      const res = await api.cancelCivitaiPromoteJob(viewJob.jobId);
      setViewJob(res.job);
      onJobUpdated(res.job);
    } catch (err: unknown) {
      onPushToast?.(getErrorMessage(err, 'Failed to cancel batch.'), 'error');
    } finally {
      setIsCancelling(false);
    }
  };

  const canStart =
    !isLocked &&
    !isStarting &&
    Boolean(pool?.hasCivitaiKey) &&
    Boolean(selectedModelVersionId) &&
    plannedSlots.length > 0;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-[2px] flex items-center justify-center p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-5xl max-h-[90vh] bg-zinc-900 border border-zinc-800 rounded-xl shadow-2xl flex flex-col overflow-hidden">
        {/* Modal Header */}
        <header className="px-5 py-3.5 border-b border-zinc-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <CalendarPlus className="w-4 h-4 text-indigo-400 shrink-0" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-zinc-100 truncate">
                Promote Model — Batch Drip Scheduler
              </h2>
              <p className="text-[11px] text-zinc-400 truncate">
                {preset?.campaignTitle
                  ? `Campaign: ${preset.campaignTitle} · Schedule staggered posts directly onto Civitai`
                  : 'Stagger attributed posts directly onto Civitai so your model keeps resurfacing over days or weeks.'}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Promote Model modal"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </header>

        {/* Two-Column Body */}
        <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,0.95fr)] divide-y lg:divide-y-0 lg:divide-x divide-zinc-800 overflow-hidden">
          {/* Left Column: Pool, Grouping & Cadence */}
          <div className="p-5 overflow-y-auto space-y-4 min-h-0">
            {pool && !pool.hasCivitaiKey && (
              <div className="rounded-lg bg-amber-950/40 border border-amber-500/40 px-3 py-2 text-xs text-amber-200">
                CIVITAI_API_KEY is not configured in the server environment. Add your key before
                scheduling posts.
              </div>
            )}
            {loadError && (
              <div className="rounded-lg bg-rose-950/40 border border-rose-500/40 px-3 py-2 text-xs text-rose-200">
                {loadError}
              </div>
            )}
            {submitError && (
              <div className="rounded-lg bg-rose-950/40 border border-rose-500/40 px-3 py-2 text-xs text-rose-200">
                {submitError}
              </div>
            )}

            <CivitaiPromoteImagePoolSection
              models={pool?.models ?? []}
              selectedModelVersionId={selectedModelVersionId}
              onSelectModelVersionId={(verId) => setSelectedModelVersionId(verId)}
              minRating={minRating}
              onChangeMinRating={setMinRating}
              unsharedOnly={unsharedOnly}
              onChangeUnsharedOnly={setUnsharedOnly}
              candidates={pool?.candidates ?? []}
              selectedImageIds={selectedImageIds}
              eligibleCount={pool?.eligibleCount ?? 0}
              excludedCount={pool?.excludedCount ?? 0}
              isLoading={isLoadingPool}
              isLocked={isLocked}
              onToggleImage={handleToggleImage}
              onSelectAllEligible={() =>
                setSelectedImageIds(
                  (pool?.candidates ?? []).filter((c) => c.eligible).map((c) => c.imageId)
                )
              }
              onClearSelection={() => setSelectedImageIds([])}
              onShuffleSelection={() => setSelectedImageIds((prev) => shuffleImageIds(prev))}
            />

            <CivitaiPromoteCadenceSection
              imagesPerPost={imagesPerPost}
              onChangeImagesPerPost={setImagesPerPost}
              targetDomain={targetDomain}
              onChangeTargetDomain={setTargetDomain}
              titleTemplate={titleTemplate}
              onChangeTitleTemplate={setTitleTemplate}
              detail={detail}
              onChangeDetail={setDetail}
              tagsInput={tagsInput}
              onChangeTagsInput={setTagsInput}
              startDate={startDate}
              onChangeStartDate={setStartDate}
              timeOfDay={timeOfDay}
              onChangeTimeOfDay={setTimeOfDay}
              cadenceMode={cadenceMode}
              onChangeCadenceMode={setCadenceMode}
              intervalDays={intervalDays}
              onChangeIntervalDays={setIntervalDays}
              weekdays={weekdays}
              onToggleWeekday={handleToggleWeekday}
              maxPostsPerDay={maxPostsPerDay}
              onChangeMaxPostsPerDay={setMaxPostsPerDay}
              skipOccupiedDays={skipOccupiedDays}
              onChangeSkipOccupiedDays={setSkipOccupiedDays}
              peakWeekdays={pool?.peakWeekdays ?? []}
              peakWeekdayLabels={pool?.peakWeekdayLabels ?? []}
              isLocked={isLocked}
            />
          </div>

          {/* Right Column: Live Preview / Live Queue Progress */}
          <div className="p-5 overflow-hidden flex flex-col min-h-[280px] lg:min-h-0 bg-zinc-950/30">
            <CivitaiPromotePreviewPane
              plannedSlots={plannedSlots}
              candidateById={candidateById}
              selectedImageCount={selectedImageIds.length}
              imagesPerPost={imagesPerPost}
              activeJob={viewJob}
              onCancelJob={() => void handleCancelJob()}
              onResetAfterJob={() => {
                setViewJob(null);
                void fetchPool({
                  modelVersionId: selectedModelVersionId,
                  rating: minRating,
                  unshared: unsharedOnly,
                });
              }}
              isCancelling={isCancelling}
            />
          </div>
        </div>

        {/* Footer Action Bar */}
        <footer className="px-5 py-3 border-t border-zinc-800 flex flex-wrap items-center justify-between gap-3 shrink-0 bg-zinc-950/50">
          <div className="text-[11px] text-zinc-400 font-mono tabular-nums">
            {viewJob ? (
              <span>
                Job {viewJob.status === 'running' ? 'active' : viewJob.status.replace(/_/g, ' ')} ·{' '}
                {viewJob.scheduledCount}/{viewJob.totalPosts} scheduled
              </span>
            ) : (
              <span>
                {plannedSlots.length} {plannedSlots.length === 1 ? 'post' : 'posts'} ·{' '}
                {targetDomain} · Flagged posts stay private Drafts
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg border border-zinc-800 bg-zinc-900 hover:border-zinc-700 text-zinc-300 text-xs font-medium cursor-pointer"
            >
              {viewJob ? 'Close' : 'Cancel'}
            </button>

            {!viewJob && (
              <button
                type="button"
                disabled={!canStart}
                onClick={() => void handleStartBatch()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {isStarting ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Starting Batch…</span>
                  </>
                ) : (
                  <>
                    <CalendarPlus className="w-3.5 h-3.5" />
                    <span>
                      Schedule {plannedSlots.length}{' '}
                      {plannedSlots.length === 1 ? 'Post' : 'Posts'}
                    </span>
                  </>
                )}
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
};
