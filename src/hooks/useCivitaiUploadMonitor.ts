import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api/client.ts';
import type { CivitaiModelUploadJob } from '../shared/civitaiUploadTypes.ts';
import type { AppToastMessage } from '../shared/types.ts';

const UPLOAD_POLL_INTERVAL_MS = 1200;

export interface CivitaiUploadProgressSummary {
  isActive: boolean;
  percent: number;
  stepText: string;
  pillText: string;
}

/**
 * Computes a concise progress percentage and status text for the header pill and dropdown.
 */
export function getCivitaiUploadProgressSummary(
  job: CivitaiModelUploadJob
): CivitaiUploadProgressSummary {
  const isActive = job.status === 'queued' || job.status === 'running';
  const currentStep =
    job.steps.find((step) => step.status === 'running') ??
    job.steps[job.currentStepIndex] ??
    null;

  let percent =
    job.totalSteps > 0 ? Math.round((job.completedSteps / job.totalSteps) * 100) : 0;
  let stepText = currentStep?.label || (job.status === 'queued' ? 'Queued…' : 'Uploading…');

  if (currentStep?.key === 'file' && job.totalBytes > 0) {
    percent = Math.min(100, Math.round((job.bytesUploaded / job.totalBytes) * 100));
    stepText = `Uploading weights · ${percent}%`;
  } else if (currentStep?.key === 'images' && job.totalImages > 0) {
    const imgRatio = Math.min(1, job.imagesUploaded / job.totalImages);
    percent = Math.min(
      99,
      Math.round(((job.completedSteps + imgRatio) / Math.max(1, job.totalSteps)) * 100)
    );
    stepText = `Uploading samples (${job.imagesUploaded}/${job.totalImages})`;
  } else if (job.status === 'completed') {
    percent = 100;
    stepText = 'Upload complete';
  }

  const shortName = job.localModelName || 'LoRA';
  const pillText =
    currentStep?.key === 'file' && job.totalBytes > 0
      ? `Uploading ${shortName} · ${percent}%`
      : `Uploading ${shortName} (${job.completedSteps}/${job.totalSteps})`;

  return {
    isActive,
    percent: Math.max(0, Math.min(100, percent)),
    stepText,
    pillText,
  };
}

interface UseCivitaiUploadMonitorOptions {
  enabled: boolean;
  pushToast: (text: string, type?: AppToastMessage['type']) => void;
  onUploadCompleted?: (job: CivitaiModelUploadJob) => void;
}

/**
 * App-level monitor for background Civitai model uploads so progress stays visible
 * in the top header and start/completion/error toasts fire even after switching tabs.
 */
export function useCivitaiUploadMonitor({
  enabled,
  pushToast,
  onUploadCompleted,
}: UseCivitaiUploadMonitorOptions) {
  const [activeUploadJob, setActiveUploadJob] = useState<CivitaiModelUploadJob | null>(null);

  // Track last notified terminal status per job so retries can notify again without duplicates
  const lastTerminalNotifiedRef = useRef<Map<string, 'completed' | 'failed'>>(new Map());
  const pushToastRef = useRef(pushToast);
  const onCompletedRef = useRef(onUploadCompleted);

  useEffect(() => {
    pushToastRef.current = pushToast;
    onCompletedRef.current = onUploadCompleted;
  }, [pushToast, onUploadCompleted]);

  const handleTerminalTransition = useCallback((job: CivitaiModelUploadJob) => {
    if (job.status !== 'completed' && job.status !== 'failed') return;
    if (lastTerminalNotifiedRef.current.get(job.id) === job.status) return;
    lastTerminalNotifiedRef.current.set(job.id, job.status);

    const name = job.localModelName || 'LoRA';
    if (job.status === 'completed') {
      const outcome =
        job.result?.finalStatus === 'Scheduled'
          ? 'Scheduled'
          : job.result?.finalStatus === 'Published'
          ? 'Published'
          : 'Draft';
      pushToastRef.current(`Civitai upload complete: ${name} (${outcome})`, 'success');
      onCompletedRef.current?.(job);
    } else {
      const reason = job.error?.trim() || 'Upload paused on error';
      pushToastRef.current(`Civitai upload failed for ${name}: ${reason}`, 'error');
    }
  }, []);

  // Reconnect once on mount/enable if a server-side upload job is already running
  useEffect(() => {
    if (!enabled) {
      setActiveUploadJob(null);
      return;
    }
    let cancelled = false;
    api
      .listCivitaiModelUploadJobs()
      .then((res) => {
        if (cancelled) return;
        const running = res.items.find((j) => j.status === 'running' || j.status === 'queued');
        if (running) {
          setActiveUploadJob((prev) => prev ?? running);
        }
      })
      .catch(() => {
        // Ignore reconnect errors when Civitai API or network is unavailable
      });

    return () => {
      cancelled = true;
    };
  }, [enabled]);

  const isJobActive = Boolean(
    activeUploadJob && (activeUploadJob.status === 'queued' || activeUploadJob.status === 'running')
  );
  const activeJobId = activeUploadJob?.id ?? null;

  // Poll only while a job is actively queued or running
  useEffect(() => {
    if (!enabled || !isJobActive || !activeJobId) return;
    let cancelled = false;

    const timer = window.setInterval(async () => {
      try {
        const res = await api.getCivitaiModelUploadJob(activeJobId);
        if (cancelled) return;
        setActiveUploadJob(res.job);
        handleTerminalTransition(res.job);
      } catch {
        // Keep polling through transient network hiccups
      }
    }, UPLOAD_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [enabled, isJobActive, activeJobId, handleTerminalTransition]);

  const trackStartedUpload = useCallback((job: CivitaiModelUploadJob, isRetry = false) => {
    lastTerminalNotifiedRef.current.delete(job.id);
    setActiveUploadJob(job);
    const name = job.localModelName || 'LoRA';
    pushToastRef.current(
      isRetry
        ? `Retrying Civitai upload for ${name}`
        : `Started Civitai upload for ${name}`,
      'info'
    );
  }, []);

  const syncUploadJob = useCallback(
    (job: CivitaiModelUploadJob) => {
      if (job.status === 'queued' || job.status === 'running') {
        lastTerminalNotifiedRef.current.delete(job.id);
      }
      setActiveUploadJob(job);
      handleTerminalTransition(job);
    },
    [handleTerminalTransition]
  );

  const clearUploadJob = useCallback(() => {
    setActiveUploadJob(null);
  }, []);

  return {
    activeUploadJob,
    trackStartedUpload,
    syncUploadJob,
    clearUploadJob,
  };
}
