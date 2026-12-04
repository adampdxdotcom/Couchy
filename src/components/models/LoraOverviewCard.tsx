import React from 'react';
import { RefreshCw } from 'lucide-react';
import { api } from '../../api/client.ts';
import { formatBytes, getModelAvailabilityInfo } from '../../shared/utils.ts';
import type { LoraCategory, LoraExplorerItem } from '../../shared/types.ts';
import { CharacterPortraitImage } from '../character/CharacterPortraitImage.tsx';
import { InlineEditableTitle } from '../shared/InlineEditableTitle.tsx';

interface LoraOverviewCardProps {
  lora: LoraExplorerItem;
  isSyncingModels?: boolean;
  onSyncModels?: () => Promise<void>;
  onRename: (nextName: string) => Promise<void>;
  onRefresh: () => Promise<void>;
  onOpenLightbox: (url: string) => void;
}

/**
 * Primary overview card for a single LoRA: editable title, classification picker,
 * pending-import banner, cached Civitai preview strip, metrics grid, and linked characters.
 */
export const LoraOverviewCard: React.FC<LoraOverviewCardProps> = ({
  lora,
  isSyncingModels = false,
  onSyncModels,
  onRename,
  onRefresh,
  onOpenLightbox,
}) => {
  const avail = getModelAvailabilityInfo(lora);
  const previews = lora.previewImages || [];
  const characterPortrait =
    lora.loraCategory === 'character'
      ? lora.characters.find((c) => c.portraitThumbnailUrl) || null
      : null;
  const characterPortraitUrl = characterPortrait?.portraitThumbnailUrl || null;

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-6 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-4 min-w-0">
          {characterPortraitUrl && (
            <button
              type="button"
              onClick={() => onOpenLightbox(characterPortraitUrl)}
              className="w-16 h-16 rounded-xl overflow-hidden border border-zinc-700 hover:border-indigo-500/70 bg-zinc-950 shrink-0 cursor-pointer transition-colors"
              title="View linked character portrait"
            >
              <CharacterPortraitImage
                src={characterPortraitUrl}
                alt={lora.name}
                crop={characterPortrait?.portraitCrop}
              />
            </button>
          )}
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2.5">
              <InlineEditableTitle
                value={lora.name}
                resetKey={lora.filename}
                editTooltip="Click to rename LoRA (local display name only)"
                ariaLabel="Rename LoRA"
                onCommit={onRename}
              />
              {lora.baseModel && (
                <span className="px-2 py-0.5 text-[11px] font-mono bg-zinc-950 border border-zinc-700 text-indigo-300 rounded">
                  {lora.baseModel}
                </span>
              )}
              {lora.isHidden && (
                <span className="text-xs font-medium text-amber-400">· Hidden from Couchy</span>
              )}
            </div>
            <p className="text-xs font-mono text-zinc-400 break-all">
              {lora.filename} · {lora.comfyuiPath || lora.filePath || 'Not locally installed'} ·{' '}
              {formatBytes(lora.fileSize)}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3 text-xs">
          <label className="text-zinc-400">Classification:</label>
          <select
            value={lora.loraCategory}
            onChange={async (e) => {
              await api.classifyLora(lora.filename, e.target.value as LoraCategory);
              await onRefresh();
            }}
            className="px-3 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-zinc-100"
          >
            <option value="unclassified">Unclassified</option>
            <option value="character">Character</option>
            <option value="style">Style</option>
            <option value="clothing">Clothing / Outfit</option>
            <option value="concept">Concept</option>
            <option value="pose">Pose</option>
            <option value="object">Object</option>
            <option value="other">Other</option>
          </select>
        </div>
      </div>

      {avail.state === 'pending_import' && (
        <div className="flex flex-wrap items-center justify-between gap-3 bg-amber-500/10 border border-amber-500/35 rounded-lg px-4 py-3 text-xs">
          <div className="space-y-0.5 text-amber-200 min-w-0">
            <div className="font-medium">
              Downloaded locally, but not yet detected in ComfyUI
            </div>
            <div className="text-[11px] text-amber-200/80 font-mono break-all">
              Stored in {lora.downloadFilePath || 'downloads folder'} — copy to ComfyUI loras
              folder (or refresh ComfyUI) to enable this LoRA for generation and @mention.
            </div>
          </div>
          {onSyncModels && (
            <button
              type="button"
              disabled={isSyncingModels}
              onClick={onSyncModels}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-amber-100 rounded-lg cursor-pointer disabled:opacity-50 shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncingModels ? 'animate-spin' : ''}`} />
              <span>{isSyncingModels ? 'Checking...' : 'Re-check ComfyUI'}</span>
            </button>
          )}
        </div>
      )}

      {/* Cached Civitai Preview Strip */}
      {previews.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center justify-between text-[11px] text-zinc-400">
            <span className="font-medium text-zinc-300">Civitai Preview Thumbnails</span>
            <span className="font-mono">{previews.length} cached locally</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {previews.map((p, idx) => (
              <button
                key={`${p.filename}-${idx}`}
                type="button"
                onClick={() => onOpenLightbox(p.url)}
                className="group relative aspect-[4/3] bg-zinc-950 border border-zinc-800 hover:border-indigo-500/60 rounded-lg overflow-hidden cursor-pointer transition-colors"
              >
                <img
                  src={p.url}
                  alt={`${lora.name} preview ${idx + 1}`}
                  className="w-full h-full object-cover group-hover:scale-[1.02] transition-transform duration-200"
                  loading="lazy"
                />
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3 text-xs font-mono tabular-nums">
        <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-3" title={avail.tooltip}>
          <span className="block text-[10px] font-sans text-zinc-400">Status</span>
          <span className={avail.colorClass}>{avail.label}</span>
        </div>
        <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-3">
          <span className="block text-[10px] font-sans text-zinc-400">Images Using It</span>
          <span className="text-zinc-100">{lora.imageCount}</span>
        </div>
        <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-3">
          <span className="block text-[10px] font-sans text-zinc-400">Average Rating</span>
          <span className="text-amber-400">★ {lora.averageRating}</span>
        </div>
        <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-3">
          <span className="block text-[10px] font-sans text-zinc-400">Model Strength Range</span>
          <span className="text-zinc-100">
            {lora.minModelStrength ?? '—'} to {lora.maxModelStrength ?? '—'}
          </span>
        </div>
        <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-3">
          <span className="block text-[10px] font-sans text-zinc-400">Recommended Weight</span>
          <span className="text-indigo-300">
            {lora.recommendedWeight !== null && lora.recommendedWeight !== undefined
              ? `${lora.recommendedWeight.toFixed(2)}x`
              : '—'}
          </span>
        </div>
        <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-3">
          <span className="block text-[10px] font-sans text-zinc-400">SHA256 / AutoV2</span>
          <span className="text-zinc-100 truncate block">
            {lora.autov2Hash || lora.sha256Hash?.slice(0, 10) || 'Unverified'}
          </span>
        </div>
      </div>

      {lora.characters.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-300">
          <span className="text-zinc-400">Linked Characters:</span>
          {lora.characters.map((c) => (
            <span
              key={`${c.id}-${c.appearanceLabel}`}
              className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-zinc-950 border border-zinc-800 text-zinc-200"
            >
              {c.portraitThumbnailUrl && (
                <span className="w-4 h-4 rounded overflow-hidden shrink-0 inline-flex">
                  <CharacterPortraitImage
                    src={c.portraitThumbnailUrl}
                    alt={c.name}
                    crop={c.portraitCrop}
                  />
                </span>
              )}
              <span>
                {c.name} ({c.appearanceLabel})
              </span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
};
