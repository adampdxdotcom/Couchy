import React, { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { api } from '../api/client.ts';
import type { GenerationReadinessResponse } from '../shared/apiTypes.ts';

interface ReadinessBannerProps {
  /** Latest readiness payload pushed from System settings, overriding the startup probe */
  readinessOverride: GenerationReadinessResponse | null;
  hidden: boolean;
  onOpenSetup: () => void;
}

const DISMISS_STORAGE_KEY = 'couchy_readiness_banner_dismissed';

/**
 * Runs a deferred startup ComfyUI/Krea 2 readiness probe and displays a dismissible
 * setup warning banner whenever required default weights or custom nodes are missing.
 */
export const ReadinessBanner: React.FC<ReadinessBannerProps> = ({
  readinessOverride,
  hidden,
  onOpenSetup,
}) => {
  const [probedReadiness, setProbedReadiness] = useState<GenerationReadinessResponse | null>(null);
  const [dismissed, setDismissed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(DISMISS_STORAGE_KEY) === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    let active = true;
    // Defer non-critical probe so initial gallery & settings requests get HTTP/1.1 priority
    const timer = window.setTimeout(() => {
      api
        .getGenerationReadiness()
        .then((res) => {
          if (active) setProbedReadiness(res);
        })
        .catch(() => {
          // ignore startup check failure
        });
    }, 450);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, []);

  const readiness = readinessOverride ?? probedReadiness;
  if (!readiness?.needsAttention || dismissed || hidden) {
    return null;
  }

  return (
    <div className="max-w-7xl mx-auto px-4 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-amber-500/10 border border-amber-500/35 text-xs text-amber-200">
        <div className="flex items-center gap-2 min-w-0">
          <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
          <span className="truncate">
            {!readiness.defaultUnetName
              ? 'First-run Krea 2 setup: pick your default base model to enable generation.'
              : 'Krea 2 setup needs attention: one or more required ComfyUI nodes or default weights are missing.'}
          </span>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onOpenSetup}
            className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/40 text-amber-100 font-medium cursor-pointer"
          >
            Open Setup
          </button>
          <button
            type="button"
            aria-label="Dismiss setup notice"
            onClick={() => {
              setDismissed(true);
              try {
                localStorage.setItem(DISMISS_STORAGE_KEY, '1');
              } catch {
                // ignore storage error
              }
            }}
            className="p-1 rounded-lg text-amber-300/80 hover:text-amber-100 hover:bg-amber-500/15 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
