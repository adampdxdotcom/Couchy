import React, { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Layers,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import { api } from '../api/client.ts';
import { useScopedGalleryImages } from '../hooks/useScopedGalleryImages.ts';
import type { ImageRecord, LoraExplorerItem } from '../shared/types.ts';
import { LoraCivitaiDescriptionCard } from './models/LoraCivitaiDescriptionCard.tsx';
import { LinkCivitaiModelModal } from './models/LinkCivitaiModelModal.tsx';
import { LoraOverviewCard } from './models/LoraOverviewCard.tsx';
import {
  LoraMentionSettingsCard,
  type LoraMentionConfigPatch,
} from './models/LoraMentionSettingsCard.tsx';
import { useCivitaiRedDomain } from './civitai/civitaiDomainPref.ts';

interface LoraDetailViewProps {
  lora: LoraExplorerItem;
  refreshVersion?: number;
  impactReport: any | null;
  isFetchingCivitai: boolean;
  isRefreshingStats?: boolean;
  isLinkingCivitai?: boolean;
  isRedownloading?: boolean;
  civitaiActivityNotificationsEnabled?: boolean;
  onBack: () => void;
  onLoadImpact: (filename: string) => void;
  onFilterGalleryByLora: (filename: string) => void;
  onFetchFromCivitai: (modelId: number) => void;
  onRefreshStats?: (modelId: number) => Promise<void>;
  onLinkCivitaiModel?: (
    modelId: number,
    payload: {
      input?: string;
      versionId?: string;
      modelId?: string;
      domain?: 'civitai.com' | 'civitai.red';
    }
  ) => Promise<void>;
  onToggleVisibility: (loraName: string, isHidden: boolean) => Promise<void>;
  onRedownloadLora?: (loraName: string) => Promise<void>;
  onUpdateMentionConfig: (loraName: string, payload: LoraMentionConfigPatch) => Promise<void>;
  onRefresh: () => Promise<void>;
  onSyncModels?: () => Promise<void>;
  isSyncingModels?: boolean;
  onOpenImage: (img: ImageRecord) => void;
  onPushToast?: (text: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
}

/**
 * Detailed inspection and configuration view for a single LoRA,
 * composing overview metadata, @mention settings, Civitai description, and scoped galleries.
 */
export const LoraDetailView: React.FC<LoraDetailViewProps> = ({
  lora,
  refreshVersion = 0,
  impactReport,
  isFetchingCivitai,
  isRefreshingStats = false,
  isLinkingCivitai = false,
  isRedownloading = false,
  civitaiActivityNotificationsEnabled = true,
  onBack,
  onLoadImpact,
  onFilterGalleryByLora,
  onFetchFromCivitai,
  onRefreshStats,
  onLinkCivitaiModel,
  onToggleVisibility,
  onRedownloadLora,
  onUpdateMentionConfig,
  onRefresh,
  onSyncModels,
  isSyncingModels = false,
  onOpenImage,
  onPushToast,
}) => {
  const { resolveUrl } = useCivitaiRedDomain();
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);
  const [showLinkModal, setShowLinkModal] = useState(false);
  const resolvedCivitaiUrl = lora.civitaiUrl ? resolveUrl(lora.civitaiUrl) : null;
  const canRedownload = Boolean(
    lora.isHidden &&
      !lora.isInstalled &&
      !lora.downloadFilePath &&
      lora.redownloadProvider &&
      onRedownloadLora
  );

  const scopedFilter = useMemo(
    () => ({
      loras: [lora.filename],
      rejectedMode: 'include' as const,
      archivedMode: 'include' as const,
      sortBy: 'newest' as const,
    }),
    [lora.filename]
  );
  const { items: associatedImages } = useScopedGalleryImages(scopedFilter, refreshVersion);
  const highestRated = useMemo(
    () =>
      [...associatedImages]
        .filter((i) => i.rating >= 4)
        .sort((a, b) => b.rating - a.rating)
        .slice(0, 6),
    [associatedImages]
  );

  return (
    <div className="px-6 py-6 max-w-7xl mx-auto space-y-6">
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 text-xs font-medium text-zinc-300 hover:text-white cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to LoRA Explorer</span>
        </button>

        <div className="flex flex-wrap items-center gap-2">
          {lora.modelId && (
            <button
              type="button"
              disabled={isFetchingCivitai}
              onClick={() => onFetchFromCivitai(lora.modelId!)}
              title="Check Civitai first, then Hugging Face"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-zinc-900 border border-zinc-700 hover:border-indigo-500/70 disabled:opacity-50 text-zinc-100 rounded-lg cursor-pointer transition-colors"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isFetchingCivitai ? 'animate-spin text-indigo-400' : ''}`}
              />
              <span>{isFetchingCivitai ? 'Fetching Details...' : 'Fetch Details'}</span>
            </button>
          )}
          {resolvedCivitaiUrl && (
            <a
              href={resolvedCivitaiUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-indigo-300 hover:text-indigo-200 rounded-lg transition-colors"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>
                {resolvedCivitaiUrl.includes('civitai.red') ? 'View on Civitai.red' : 'View on Civitai'}
              </span>
            </a>
          )}
          {lora.hfRepoId && (
            <a
              href={`https://huggingface.co/${lora.hfRepoId}`}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-amber-300 hover:text-amber-200 rounded-lg transition-colors"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>View on Hugging Face</span>
            </a>
          )}
          <button
            type="button"
            onClick={() => onLoadImpact(lora.filename)}
            className="px-3 py-1.5 text-xs font-medium bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-zinc-200 rounded-lg cursor-pointer"
          >
            Usage Impact
          </button>
          <button
            type="button"
            onClick={() => onFilterGalleryByLora(lora.filename)}
            className="px-3 py-1.5 text-xs font-medium bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-zinc-200 rounded-lg cursor-pointer whitespace-nowrap shrink-0"
          >
            Filter Gallery
          </button>
          {canRedownload && (
            <button
              type="button"
              disabled={isRedownloading}
              onClick={() => onRedownloadLora?.(lora.filename)}
              title={`Redownload ${lora.name} from ${
                lora.redownloadProvider === 'huggingface' ? 'Hugging Face' : 'Civitai'
              }`}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border bg-indigo-500/15 border-indigo-500/50 text-indigo-200 hover:bg-indigo-500/25 disabled:opacity-50 cursor-pointer transition-colors whitespace-nowrap shrink-0"
            >
              {isRedownloading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              <span>{isRedownloading ? 'Queueing...' : 'Redownload'}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => onToggleVisibility(lora.filename, !Boolean(lora.isHidden))}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border cursor-pointer transition-colors whitespace-nowrap shrink-0 ${
              lora.isHidden
                ? 'bg-amber-500/15 border-amber-500/50 text-amber-200 hover:bg-amber-500/25'
                : 'bg-zinc-900 border-zinc-800 hover:border-zinc-700 text-zinc-300 hover:text-zinc-100'
            }`}
          >
            {lora.isHidden ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            <span>{lora.isHidden ? 'Unhide' : 'Hide'}</span>
          </button>
          <button
            type="button"
            disabled={associatedImages.length === 0}
            onClick={() =>
              api.exportImagesZip({
                imageIds: associatedImages.map((i) => i.id),
                archiveName: `lora-${lora.name}`,
              })
            }
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white rounded-lg cursor-pointer whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            <span className="font-mono tabular-nums">Export ({associatedImages.length})</span>
          </button>
        </div>
      </div>

      <LoraOverviewCard
        lora={lora}
        isSyncingModels={isSyncingModels}
        onSyncModels={onSyncModels}
        onRename={(nextName) => onUpdateMentionConfig(lora.filename, { name: nextName })}
        onRefresh={onRefresh}
        onOpenLightbox={setLightboxUrl}
      />

      <LoraMentionSettingsCard
        lora={lora}
        onUpdateMentionConfig={onUpdateMentionConfig}
        onRefresh={onRefresh}
        onPushToast={onPushToast}
      />

      {/* Dedicated Source Description Area (Civitai or Hugging Face Model Card) */}
      <LoraCivitaiDescriptionCard
        lora={lora}
        civitaiActivityNotificationsEnabled={civitaiActivityNotificationsEnabled}
        isFetchingCivitai={isFetchingCivitai}
        isRefreshingStats={isRefreshingStats}
        onFetchFromCivitai={onFetchFromCivitai}
        onRefreshStats={async (id) => {
          if (onRefreshStats) {
            await onRefreshStats(id);
          }
        }}
        onOpenLinkModal={() => setShowLinkModal(true)}
      />

      {/* Model Usage Impact Report */}
      {impactReport && (
        <div className="bg-zinc-950 border border-indigo-500/50 rounded-xl p-5 space-y-2 text-xs">
          <h3 className="text-sm font-display font-semibold text-zinc-100">
            Model Usage Impact Report — {impactReport.modelName}
          </h3>
          <p className="text-zinc-400">
            Removing this model will impact{' '}
            <strong className="font-mono text-zinc-100">{impactReport.dependentImageCount}</strong>{' '}
            historical image(s),{' '}
            <strong className="font-mono text-zinc-100">
              {impactReport.dependentWorkflowCount}
            </strong>{' '}
            workflow(s), and{' '}
            <strong className="font-mono text-zinc-100">{impactReport.characters.length}</strong>{' '}
            linked character profile(s).
          </p>
        </div>
      )}

      {/* Highest-Rated Images */}
      {highestRated.length > 0 && (
        <div className="space-y-3">
          <h3 className="text-sm font-display font-semibold text-zinc-100">
            Highest-Rated Images Using {lora.name}
          </h3>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {highestRated.map((img) => (
              <div
                key={img.id}
                onClick={() => onOpenImage(img)}
                className="bg-zinc-900 border border-zinc-800 rounded-lg overflow-hidden cursor-pointer"
              >
                <img
                  src={img.thumbnailUrl}
                  alt={img.filename}
                  className="w-full aspect-square object-cover"
                />
                <div className="p-2 text-xs flex justify-between">
                  <span className="truncate text-zinc-200">{img.filename}</span>
                  <span className="text-amber-400 font-mono">★ {img.rating}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* All Associated Images */}
      <div className="space-y-3">
        <h3 className="text-sm font-display font-semibold text-zinc-100">
          All Associated Images ({associatedImages.length})
        </h3>
        {associatedImages.length === 0 ? (
          <div className="bg-zinc-900/50 border border-zinc-800 rounded-lg p-6 text-center text-xs text-zinc-500 flex items-center justify-center gap-2">
            <Layers className="w-4 h-4" />
            <span>No indexed gallery images reference this LoRA yet.</span>
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
            {associatedImages.map((img) => {
              const loraEntry = img.loras.find(
                (l) => l.loraName.toLowerCase() === lora.filename.toLowerCase()
              );
              return (
                <div
                  key={img.id}
                  onClick={() => onOpenImage(img)}
                  className="bg-zinc-900 border border-zinc-800 rounded-lg overflow-hidden cursor-pointer"
                >
                  <img
                    src={img.thumbnailUrl}
                    alt={img.filename}
                    className="w-full aspect-square object-cover"
                  />
                  <div className="p-2 text-xs space-y-0.5">
                    <div className="truncate text-zinc-200">{img.filename}</div>
                    {loraEntry && (
                      <div className="text-[11px] font-mono text-zinc-400">
                        M:{loraEntry.modelStrength} · C:{loraEntry.clipStrength}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Preview Thumbnail Lightbox */}
      {lightboxUrl && (
        <div
          className="fixed inset-0 z-50 bg-black/85 flex items-center justify-center p-6"
          onClick={() => setLightboxUrl(null)}
        >
          <button
            type="button"
            onClick={() => setLightboxUrl(null)}
            className="absolute top-4 right-4 p-2 rounded-full bg-zinc-900/80 border border-zinc-700 text-zinc-200 hover:text-white cursor-pointer"
            aria-label="Close preview"
          >
            <X className="w-5 h-5" />
          </button>
          <img
            src={lightboxUrl}
            alt="Civitai preview"
            className="max-w-full max-h-[85vh] rounded-xl border border-zinc-800 object-contain"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}

      {/* Manual Civitai Link Modal (Paste URL/Version ID or My Uploads) */}
      {showLinkModal && lora.modelId && (
        <LinkCivitaiModelModal
          lora={lora}
          isSubmitting={isLinkingCivitai}
          onClose={() => setShowLinkModal(false)}
          onLink={async (payload) => {
            if (onLinkCivitaiModel) {
              await onLinkCivitaiModel(lora.modelId!, payload);
            }
          }}
        />
      )}
    </div>
  );
};
