import React, { useState } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Pencil,
  RefreshCw,
  Send,
} from 'lucide-react';
import { api } from '../../../api/client.ts';
import type {
  CivitaiDraftModelItem,
  CivitaiDraftModelVersionSummary,
  CivitaiPublishActionRequest,
  CivitaiScheduledImagePostItem,
} from '../../../shared/civitaiUploadTypes.ts';
import {
  formatDateTimeLabel,
  getDefaultScheduleLocalValue,
  localDateTimeToIso,
  toDateTimeLocalValue,
} from '../upload/civitaiUploadHelpers.ts';
import { CivitaiScheduleCalendarPicker } from './CivitaiScheduleCalendarPicker.tsx';
import { useCivitaiRedDomain } from '../civitaiDomainPref.ts';
import { invalidateCivitaiScheduleCache } from './useCivitaiScheduleData.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';

interface CivitaiDraftsAndScheduledPanelProps {
  items: CivitaiDraftModelItem[];
  scheduledImages?: CivitaiScheduledImagePostItem[];
  isLoading: boolean;
  error: string | null;
  onRefresh: () => void;
  onActionSuccess: () => void;
  onOpenUploader: () => void;
  onEditModel?: (modelId: number, versionId?: number | null) => void;
}

interface ScheduleEditorState {
  key: string;
  value: string;
}

/**
 * Displays the creator's Civitai Draft models, Scheduled models, and Published models
 * with Scheduled versions, offering quick inline Publish Now and Schedule actions.
 */
export const CivitaiDraftsAndScheduledPanel: React.FC<CivitaiDraftsAndScheduledPanelProps> = ({
  items,
  scheduledImages = [],
  isLoading,
  error,
  onRefresh,
  onActionSuccess,
  onOpenUploader,
  onEditModel,
}) => {
  const { resolveUrl } = useCivitaiRedDomain();
  const [scheduleEditor, setScheduleEditor] = useState<ScheduleEditorState | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(
    null
  );

  const runPublishAction = async (key: string, payload: CivitaiPublishActionRequest) => {
    setBusyKey(key);
    setFeedback(null);
    try {
      const res = await api.publishOrRescheduleCivitaiModel(payload);
      setScheduleEditor(null);
      setFeedback({
        type: 'success',
        message:
          res.status === 'Scheduled'
            ? `Scheduled for ${formatDateTimeLabel(res.publishedAt) ?? res.publishedAt}.`
            : 'Published on Civitai.',
      });
      invalidateCivitaiScheduleCache();
      onActionSuccess();
    } catch (err: unknown) {
      setFeedback({
        type: 'error',
        message: getErrorMessage(err, 'Failed to update Civitai release status.'),
      });
    } finally {
      setBusyKey(null);
    }
  };

  const openScheduleInput = (key: string, currentIso: string | null) => {
    let initial = getDefaultScheduleLocalValue();
    if (currentIso) {
      const parsed = new Date(currentIso);
      if (!Number.isNaN(parsed.getTime()) && parsed.getTime() > Date.now()) {
        initial = toDateTimeLocalValue(parsed);
      }
    }
    setScheduleEditor({ key, value: initial });
    setFeedback(null);
  };

  const renderStatusText = (status: string, publishedAt: string | null) => {
    const normalized = status.toLowerCase();
    if (normalized === 'scheduled') {
      const when = formatDateTimeLabel(publishedAt);
      return (
        <span className="text-amber-300 font-medium">
          Scheduled{when ? ` · ${when}` : ''}
        </span>
      );
    }
    if (normalized === 'draft') {
      return <span className="text-zinc-300 font-medium">Draft</span>;
    }
    return <span className="text-emerald-400 font-medium">{status}</span>;
  };

  const renderActionBar = (
    key: string,
    target: {
      targetType: 'model' | 'version';
      modelId: number;
      versionId?: number;
      versionIds?: number[];
      currentPublishedAt: string | null;
      hasFiles: boolean;
    }
  ) => {
    const isEditingSchedule = scheduleEditor?.key === key;
    const isBusy = busyKey === key;

    if (isEditingSchedule) {
      return (
        <div className="flex flex-col sm:flex-row sm:items-start gap-3 pt-2">
          <CivitaiScheduleCalendarPicker
            value={scheduleEditor.value}
            onChange={(nextVal) => setScheduleEditor({ key, value: nextVal })}
            drafts={items}
            scheduledImages={scheduledImages}
            excludeKey={key}
            disabled={isBusy}
          />
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isBusy}
              onClick={() => {
                const iso = localDateTimeToIso(scheduleEditor.value);
                if (!iso || new Date(iso).getTime() <= Date.now()) {
                  setFeedback({ type: 'error', message: 'Choose a future date and time.' });
                  return;
                }
                void runPublishAction(key, {
                  targetType: target.targetType,
                  modelId: target.modelId,
                  versionId: target.versionId,
                  versionIds: target.versionIds,
                  action: 'schedule',
                  scheduledAt: iso,
                });
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer disabled:opacity-50"
            >
              {isBusy && <Loader2 className="w-3 h-3 animate-spin" />}
              <span>Confirm Schedule</span>
            </button>
            <button
              type="button"
              disabled={isBusy}
              onClick={() => setScheduleEditor(null)}
              className="px-2.5 py-1.5 text-zinc-400 hover:text-zinc-200 cursor-pointer"
            >
              Cancel
            </button>
          </div>
        </div>
      );
    }

    return (
      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
        <button
          type="button"
          disabled={isBusy || !target.hasFiles}
          title={
            target.hasFiles
              ? 'Schedule release date and time'
              : 'Upload a model file before scheduling'
          }
          onClick={() => openScheduleInput(key, target.currentPublishedAt)}
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <CalendarClock className="w-3 h-3 text-amber-400" />
          <span>{target.currentPublishedAt ? 'Reschedule' : 'Schedule'}</span>
        </button>

        <button
          type="button"
          disabled={isBusy || !target.hasFiles}
          title={
            target.hasFiles ? 'Publish immediately on Civitai' : 'Upload a model file before publishing'
          }
          onClick={() =>
            void runPublishAction(key, {
              targetType: target.targetType,
              modelId: target.modelId,
              versionId: target.versionId,
              versionIds: target.versionIds,
              action: 'publish',
            })
          }
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {isBusy ? <Loader2 className="w-3 h-3 animate-spin" /> : <Send className="w-3 h-3" />}
          <span>Publish Now</span>
        </button>
      </div>
    );
  };

  if (isLoading && items.length === 0) {
    return (
      <div className="flex items-center justify-center gap-2 py-10 text-zinc-400">
        <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
        <span>Loading Civitai drafts and scheduled releases…</span>
      </div>
    );
  }

  if (error) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-200">
        <div className="flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{error}</span>
        </div>
        <button
          type="button"
          onClick={onRefresh}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 text-zinc-100 font-medium cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Retry</span>
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {feedback && (
        <div
          className={`px-3 py-2 rounded-lg border flex items-center gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-200'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-200'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}

      {items.length === 0 ? (
        <div className="py-8 px-4 text-center rounded-lg bg-zinc-950 border border-zinc-800/80 space-y-2.5">
          <p className="text-zinc-300 font-medium">No drafts or scheduled releases on Civitai</p>
          <p className="text-[11px] text-zinc-500 max-w-md mx-auto">
            Models saved as drafts or scheduled for a future release appear here so you can publish or reschedule them anytime.
          </p>
          <button
            type="button"
            onClick={onOpenUploader}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer"
          >
            <span>Upload a LoRA</span>
          </button>
        </div>
      ) : (
        <div className="divide-y divide-zinc-800/80 rounded-lg border border-zinc-800 bg-zinc-950/60">
          {items.map((item) => {
            const isModelActionable =
              item.status.toLowerCase() === 'draft' || item.status.toLowerCase() === 'scheduled';
            const totalFiles = item.versions.reduce((sum, v) => sum + v.fileCount, 0);
            const actionableVersions: CivitaiDraftModelVersionSummary[] = isModelActionable
              ? []
              : item.versions.filter((v) => v.status.toLowerCase() !== 'published');

            return (
              <div key={item.id} className="p-3.5 space-y-2.5">
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-zinc-100 truncate">
                        {item.name}
                      </span>
                      <span className="font-mono text-[11px] text-zinc-500">#{item.id}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-400">
                      <span>{item.type}</span>
                      <span className="text-zinc-600">·</span>
                      {renderStatusText(item.status, item.publishedAt)}
                      <span className="text-zinc-600">·</span>
                      <span className="font-mono tabular-nums">
                        {item.versions.length} {item.versions.length === 1 ? 'version' : 'versions'}
                      </span>
                      <span className="text-zinc-600">·</span>
                      <span className="font-mono tabular-nums">
                        {totalFiles} {totalFiles === 1 ? 'file' : 'files'}
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    {onEditModel && (
                      <button
                        type="button"
                        onClick={() => onEditModel(item.id, item.versions[0]?.id ?? null)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-600/20 border border-indigo-500/45 hover:border-indigo-400 text-indigo-200 font-medium cursor-pointer"
                      >
                        <Pencil className="w-3 h-3" />
                        <span>Edit</span>
                      </button>
                    )}
                    <a
                      href={resolveUrl(item.wizardUrl)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-300"
                    >
                      <span>Wizard</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                    <a
                      href={resolveUrl(item.url)}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-300"
                    >
                      <span>Open</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>

                {/* Whole-model Draft / Scheduled action bar */}
                {isModelActionable &&
                  renderActionBar(`model-${item.id}`, {
                    targetType: 'model',
                    modelId: item.id,
                    versionIds: item.versions.map((v) => v.id),
                    currentPublishedAt: item.publishedAt,
                    hasFiles: totalFiles > 0,
                  })}

                {/* Per-version rows for Published models that have Scheduled/Draft new versions */}
                {actionableVersions.length > 0 && (
                  <div className="pl-3 border-l-2 border-zinc-800 space-y-2 pt-1">
                    {actionableVersions.map((ver) => {
                      const isEditingVersion = scheduleEditor?.key === `version-${ver.id}`;
                      return (
                      <div
                        key={ver.id}
                        className={`flex flex-col ${
                          isEditingVersion ? '' : 'sm:flex-row sm:items-center justify-between'
                        } gap-2`}
                      >
                        <div className="text-[11px] text-zinc-300 flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-zinc-100">{ver.name}</span>
                          {ver.baseModel && (
                            <>
                              <span className="text-zinc-600">·</span>
                              <span className="text-zinc-400">{ver.baseModel}</span>
                            </>
                          )}
                          <span className="text-zinc-600">·</span>
                          {renderStatusText(ver.status, ver.publishedAt)}
                        </div>

                        {renderActionBar(`version-${ver.id}`, {
                          targetType: 'version',
                          modelId: item.id,
                          versionId: ver.id,
                          currentPublishedAt: ver.publishedAt,
                          hasFiles: ver.hasFiles,
                        })}
                      </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
