import React from 'react';
import { FolderOpen, RefreshCw, Settings } from 'lucide-react';
import type { GalleryViewLayout } from '../GalleryFilterBar.tsx';

interface GalleryLoadingSkeletonProps {
  layout: GalleryViewLayout;
  gridClasses: string;
}

/**
 * Layout-matching loading skeleton shown while the gallery image list is in-flight.
 */
export const GalleryLoadingSkeleton: React.FC<GalleryLoadingSkeletonProps> = ({
  layout,
  gridClasses,
}) => (
  <div className="px-6 py-5 space-y-4">
    <div className="flex items-center gap-2">
      <div className="w-4 h-4 rounded-full border-2 border-indigo-500 border-t-transparent animate-spin shrink-0" />
      <span className="text-xs text-zinc-400 font-medium">Loading indexed image gallery...</span>
    </div>

    <div className={gridClasses}>
      {Array.from({ length: 12 }).map((_, idx) => (
        <div
          key={idx}
          className={`bg-zinc-900 border border-zinc-800/80 rounded-xl overflow-hidden animate-pulse ${
            layout === 'masonry' ? 'break-inside-avoid mb-4' : ''
          }`}
        >
          <div
            className={`w-full bg-zinc-800/50 ${
              layout === 'compact'
                ? 'aspect-square'
                : idx % 3 === 0
                  ? 'aspect-[2/3]'
                  : idx % 2 === 0
                    ? 'aspect-[3/4]'
                    : 'aspect-square'
            }`}
          />
          {layout !== 'compact' && (
            <div className="p-3 space-y-2">
              <div className="h-3.5 bg-zinc-800/80 rounded w-3/4" />
              <div className="h-2.5 bg-zinc-800/50 rounded w-1/2" />
            </div>
          )}
        </div>
      ))}
    </div>
  </div>
);

interface GalleryEmptyStateProps {
  mountedOutputDir: string;
  onTriggerScan: () => void;
  onOpenSystemSettings: () => void;
}

/**
 * Empty state displayed when the watched ComfyUI output directory has no indexed images or queued jobs.
 */
export const GalleryEmptyState: React.FC<GalleryEmptyStateProps> = ({
  mountedOutputDir,
  onTriggerScan,
  onOpenSystemSettings,
}) => (
  <div className="max-w-2xl mx-auto my-16 px-6 py-12 bg-zinc-900/70 border border-zinc-800/80 rounded-xl text-center space-y-5">
    <div className="w-12 h-12 rounded-xl bg-zinc-800/80 border border-zinc-700/60 flex items-center justify-center mx-auto text-indigo-400">
      <FolderOpen className="w-6 h-6" />
    </div>
    <div className="space-y-2">
      <h2 className="text-xl font-display font-semibold text-zinc-100">
        No Indexed Images in Mounted Output Directory
      </h2>
      <p className="text-sm text-zinc-400 max-w-lg mx-auto leading-relaxed">
        Couchy is actively monitoring your mounted ComfyUI output directory in read-only mode. Any
        PNG, JPEG, or WebP generations placed into the folder below are automatically indexed with
        full workflow and multi-LoRA extraction.
      </p>
    </div>

    <div className="bg-zinc-950 border border-zinc-800 rounded-lg px-4 py-3 text-xs font-mono text-zinc-300 inline-block">
      Watched Mount Path: <span className="text-indigo-300">{mountedOutputDir}</span>
    </div>

    <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
      <button
        type="button"
        onClick={onTriggerScan}
        className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-500 rounded-lg transition-colors cursor-pointer"
      >
        <RefreshCw className="w-3.5 h-3.5" />
        <span>Scan Mounted Directory Now</span>
      </button>
      <button
        type="button"
        onClick={onOpenSystemSettings}
        className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-zinc-200 bg-zinc-800 hover:bg-zinc-700 rounded-lg transition-colors cursor-pointer"
      >
        <Settings className="w-3.5 h-3.5" />
        <span>Configure Paths &amp; ComfyUI</span>
      </button>
    </div>
  </div>
);
