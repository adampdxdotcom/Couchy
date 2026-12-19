import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Circle,
  ExternalLink,
  Loader2,
  MinusCircle,
  RotateCcw,
  XCircle,
} from 'lucide-react';
import { api } from '../../../api/client.ts';
import type {
  CivitaiModelUploadJob,
  CivitaiUploadStepState,
} from '../../../shared/civitaiUploadTypes.ts';
import { useCivitaiRedDomain } from '../civitaiDomainPref.ts';
import { formatDateTimeLabel, formatFileSize } from './civitaiUploadHelpers.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';

interface CivitaiUploadProgressViewProps {
  job: CivitaiModelUploadJob;
  onJobUpdated: (job: CivitaiModelUploadJob) => void;
  onJobRetried?: (job: CivitaiModelUploadJob) => void;
  externallyPolled?: boolean;
  onCompleted?: (job: CivitaiModelUploadJob) => void;
  onStartNewUpload: () => void;
  onBackToForm: () => void;
}

const POLL_INTERVAL_MS = 1200;

function renderStepIcon(status: CivitaiUploadStepState['status']) {
  switch (status) {
    case 'completed':
      return <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />;
    case 'running':
      return <Loader2 className="w-4 h-4 text-indigo-400 animate-spin shrink-0" />;
    case 'failed':
      return <XCircle className="w-4 h-4 text-rose-400 shrink-0" />;
    case 'skipped':
      return <MinusCircle className="w-4 h-4 text-zinc-500 shrink-0" />;
    default:
      return <Circle className="w-4 h-4 text-zinc-700 shrink-0" />;
  }
}

function getScanStatusLabel(scanStatus: CivitaiModelUploadJob['scanStatus']): {
  text: string;
  className: string;
} | null {
  switch (scanStatus) {
    case 'pending':
      return { text: 'Civitai scan pending…', className: 'text-amber-300' };
    case 'scanned':
      return { text: 'Civitai scan passed', className: 'text-emerald-400' };
    case 'blocked':
      return { text: 'Image blocked by Civitai scan', className: 'text-rose-400' };
    case 'timeout':
      return { text: 'Scan still processing on Civitai', className: 'text-amber-300' };
    default:
      return null;
  }
}

/**
 * Live 5-step progress tracker ("X of 5 Completed") for Civitai model/version uploads,
 * showing byte progress, sample image scan status, resumable retry, and result links.
 */
export const CivitaiUploadProgressView: React.FC<CivitaiUploadProgressViewProps> = ({
  job,
  onJobUpdated,
  onJobRetried,
  externallyPolled = false,
  onCompleted,
  onStartNewUpload,
  onBackToForm,
}) => {
  const [isRetrying, setIsRetrying] = useState(false);
  const [retryError, setRetryError] = useState<string | null>(null);
  const notifiedCompletedIdRef = useRef<string | null>(null);

  const isActive = job.status === 'queued' || job.status === 'running';

  // Poll job progress locally only when no app-level monitor is already polling it
  useEffect(() => {
    if (!isActive || externallyPolled) return;
    let cancelled = false;
    const timer = window.setInterval(async () => {
      try {
        const res = await api.getCivitaiModelUploadJob(job.id);
        if (cancelled) return;
        onJobUpdated(res.job);
      } catch {
        // Keep polling on transient network hiccups
      }
    }, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [isActive, externallyPolled, job.id, onJobUpdated]);

  // Trigger parent refresh callback once when a job transitions to completed
  useEffect(() => {
    if (job.status === 'completed' && notifiedCompletedIdRef.current !== job.id) {
      notifiedCompletedIdRef.current = job.id;
      onCompleted?.(job);
    }
  }, [job, onCompleted]);

  const handleRetry = async () => {
    setIsRetrying(true);
    setRetryError(null);
    try {
      const res = await api.retryCivitaiModelUploadJob(job.id);
      if (onJobRetried) {
        onJobRetried(res.job);
      } else {
        onJobUpdated(res.job);
      }
    } catch (err: unknown) {
      setRetryError(getErrorMessage(err, 'Failed to retry upload job.'));
    } finally {
      setIsRetrying(false);
    }
  };

  const { activeDomain, resolveUrl } = useCivitaiRedDomain();
  const filePercent =
    job.totalBytes > 0
      ? Math.min(100, Math.round((job.bytesUploaded / job.totalBytes) * 100))
      : 0;
  const scanBadge = getScanStatusLabel(job.scanStatus);
  const draftModelUrl = job.createdModelId
    ? `https://${activeDomain}/models/${job.createdModelId}`
    : null;
  const draftWizardUrl = job.createdModelId
    ? `https://${activeDomain}/models/${job.createdModelId}/wizard`
    : null;

  return (
    <div className="space-y-4">
      {/* Header summary */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-zinc-800/80">
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center gap-2.5">
            <h4 className="text-sm font-display font-semibold text-zinc-100 truncate">
              {job.localModelName}
            </h4>
            <span className="font-mono tabular-nums text-xs text-indigo-300 shrink-0">
              {job.completedSteps} of {job.totalSteps} Completed
            </span>
          </div>
          <div className="text-[11px] text-zinc-400 flex flex-wrap items-center gap-1.5">
            <span>{job.mode === 'new_version' ? 'New Version' : 'New Model'}</span>
            <span className="text-zinc-600">·</span>
            <span className="capitalize">Target: {job.publishMode}</span>
            <span className="text-zinc-600">·</span>
            <span
              className={
                job.status === 'completed'
                  ? 'text-emerald-400 font-medium'
                  : job.status === 'failed'
                  ? 'text-rose-400 font-medium'
                  : 'text-indigo-300 font-medium'
              }
            >
              {job.status === 'queued'
                ? 'Queued'
                : job.status === 'running'
                ? 'Uploading…'
                : job.status === 'completed'
                ? 'Finished'
                : 'Paused on error'}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {!isActive && (
            <button
              type="button"
              onClick={onStartNewUpload}
              className="px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 font-medium cursor-pointer"
            >
              Upload Another
            </button>
          )}
        </div>
      </div>

      {/* 5-step progress checklist */}
      <div className="divide-y divide-zinc-800/70 rounded-lg border border-zinc-800 bg-zinc-950/70">
        {job.steps.map((step, index) => {
          const isFileStep = step.key === 'file';
          const isImagesStep = step.key === 'images';
          const showFileBar = isFileStep && job.totalBytes > 0 && step.status !== 'pending';
          const showImageMeta = isImagesStep && job.totalImages > 0 && step.status !== 'pending';

          return (
            <div key={step.key} className="px-3.5 py-2.5 flex items-start gap-3">
              <div className="mt-0.5">{renderStepIcon(step.status)}</div>

              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`text-xs font-medium ${
                      step.status === 'failed'
                        ? 'text-rose-200'
                        : step.status === 'running' || step.status === 'completed'
                        ? 'text-zinc-100'
                        : 'text-zinc-400'
                    }`}
                  >
                    <span className="font-mono tabular-nums text-zinc-500 mr-1.5">
                      {index + 1}.
                    </span>
                    {step.label}
                  </span>

                  {showFileBar && (
                    <span className="font-mono tabular-nums text-[11px] text-zinc-300 shrink-0">
                      {formatFileSize(job.bytesUploaded)} / {formatFileSize(job.totalBytes)} ·{' '}
                      {filePercent}%
                    </span>
                  )}

                  {showImageMeta && (
                    <span className="font-mono tabular-nums text-[11px] text-zinc-300 shrink-0">
                      {job.imagesUploaded} / {job.totalImages} images
                    </span>
                  )}
                </div>

                {step.detail && (
                  <p className="text-[11px] text-zinc-400 leading-relaxed">{step.detail}</p>
                )}

                {showFileBar && (
                  <div className="h-1.5 w-full rounded-full bg-zinc-800 overflow-hidden mt-1">
                    <div
                      className={`h-full transition-all duration-300 ${
                        step.status === 'failed'
                          ? 'bg-rose-500'
                          : step.status === 'completed'
                          ? 'bg-emerald-500'
                          : 'bg-indigo-500'
                      }`}
                      style={{ width: `${filePercent}%` }}
                    />
                  </div>
                )}

                {showImageMeta && scanBadge && (
                  <div className={`text-[11px] font-medium ${scanBadge.className}`}>
                    {scanBadge.text}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* Error banner + resumable retry */}
      {job.status === 'failed' && (
        <div className="p-3.5 rounded-lg bg-rose-500/10 border border-rose-500/30 space-y-3">
          <div className="flex items-start gap-2 text-rose-200">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
            <div className="space-y-1 min-w-0">
              <div className="font-medium text-rose-100">Upload paused before completion</div>
              <p className="text-[11px] text-rose-200/90 break-words">
                {job.error || 'An error occurred during upload.'}
              </p>
              {job.createdModelId && (
                <p className="text-[11px] text-zinc-300">
                  Remote draft <span className="font-mono">#{job.createdModelId}</span> is preserved — retrying will resume from the failed step without creating a duplicate.
                </p>
              )}
            </div>
          </div>

          {retryError && <div className="text-[11px] text-rose-300">{retryError}</div>}

          <div className="flex flex-wrap items-center gap-2">
            {job.canRetry && (
              <button
                type="button"
                disabled={isRetrying}
                onClick={() => void handleRetry()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer disabled:opacity-50"
              >
                {isRetrying ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="w-3.5 h-3.5" />
                )}
                <span>{isRetrying ? 'Retrying…' : 'Retry from Failed Step'}</span>
              </button>
            )}

            {draftWizardUrl && (
              <a
                href={draftWizardUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 font-medium"
              >
                <span>Open Draft Wizard</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}

            {draftModelUrl && (
              <a
                href={draftModelUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-300 font-medium"
              >
                <span>View on Civitai</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}

            <button
              type="button"
              onClick={onBackToForm}
              className="px-3 py-1.5 rounded-lg text-zinc-400 hover:text-zinc-200 cursor-pointer"
            >
              Back to Form
            </button>
          </div>
        </div>
      )}

      {/* Completed summary & direct links */}
      {job.status === 'completed' && job.result && (
        <div className="p-3.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-emerald-200 font-medium">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>
                {job.result.finalStatus === 'Scheduled'
                  ? `Scheduled for ${formatDateTimeLabel(job.result.scheduledAt) ?? 'release'}`
                  : job.result.finalStatus === 'Published'
                  ? 'Published to Civitai'
                  : 'Saved as Civitai Draft'}
              </span>
            </div>
            <span className="text-[11px] font-mono tabular-nums text-emerald-300/80">
              Model #{job.result.civitaiModelId} · Version #{job.result.civitaiVersionId}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <a
              href={resolveUrl(job.result.modelUrl)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium"
            >
              <span>Open Model on Civitai</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
            <a
              href={resolveUrl(job.result.wizardUrl)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 font-medium"
            >
              <span>Open Wizard</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
            {job.result.postUrl && (
              <a
                href={resolveUrl(job.result.postUrl)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 font-medium"
              >
                <span>Open Sample Post ({job.result.uploadedImageCount})</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
