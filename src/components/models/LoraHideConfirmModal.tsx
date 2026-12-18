import React, { useEffect } from 'react';
import { AlertTriangle, EyeOff, Loader2, Trash2, X } from 'lucide-react';
import type { LoraExplorerItem } from '../../shared/types.ts';
import { formatBytes } from '../../shared/utils.ts';

interface LoraHideConfirmModalProps {
  lora: LoraExplorerItem;
  busyAction: 'hide' | 'delete' | null;
  onCancel: () => void;
  onHideOnly: () => void;
  onDeleteAndHide: () => void;
}

/**
 * Confirmation modal shown when hiding a LoRA whose file lives in Couchy's model downloads folder,
 * letting the user choose between hiding only or deleting the downloaded file and hiding.
 */
export const LoraHideConfirmModal: React.FC<LoraHideConfirmModalProps> = ({
  lora,
  busyAction,
  onCancel,
  onHideOnly,
  onDeleteAndHide,
}) => {
  const isBusy = busyAction !== null;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isBusy) {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isBusy, onCancel]);

  const providerLabel =
    lora.redownloadProvider === 'civitai'
      ? 'Civitai'
      : lora.redownloadProvider === 'huggingface'
        ? 'Hugging Face'
        : null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={() => {
        if (!isBusy) onCancel();
      }}
    >
      <div
        className="w-full max-w-md bg-zinc-900 border border-zinc-800 rounded-xl shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-5 py-4 border-b border-zinc-800">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-zinc-100 truncate">Hide {lora.name}?</h3>
            <p className="text-[11px] font-mono text-zinc-400 truncate mt-0.5">
              {lora.filename}
              {lora.fileSize ? ` · ${formatBytes(lora.fileSize)}` : ''}
            </p>
          </div>
          <button
            type="button"
            disabled={isBusy}
            onClick={onCancel}
            aria-label="Close"
            className="p-1 text-zinc-400 hover:text-zinc-200 disabled:opacity-40 rounded cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="px-5 py-4 space-y-3 text-xs text-zinc-300 leading-relaxed">
          <p>
            This LoRA file is stored in Couchy&apos;s model downloads folder. You can hide it while
            keeping the file on disk, or delete the downloaded file to free space and hide it.
          </p>

          {providerLabel ? (
            <p className="text-[11px] text-emerald-300/90 bg-emerald-500/10 border border-emerald-500/25 rounded-lg px-3 py-2">
              {providerLabel} download details are saved — if deleted, you can redownload it later
              from <span className="font-medium text-emerald-200">Show Hidden</span>.
            </p>
          ) : (
            <div className="flex items-start gap-2 text-[11px] text-amber-200/90 bg-amber-500/10 border border-amber-500/30 rounded-lg px-3 py-2">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0 mt-0.5" />
              <span>
                No Civitai or Hugging Face download link is saved for this LoRA, so it will not have
                a Redownload button if deleted.
              </span>
            </div>
          )}

          {lora.hasReadOnlyComfyCopy && (
            <p className="text-[11px] text-zinc-400 bg-zinc-950/80 border border-zinc-800 rounded-lg px-3 py-2">
              Note: a read-only copy also exists in ComfyUI&apos;s models folder and will not be
              removed.
            </p>
          )}
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-end gap-2 px-5 py-3.5 bg-zinc-950/60 border-t border-zinc-800">
          <button
            type="button"
            disabled={isBusy}
            onClick={onCancel}
            className="px-3 py-1.5 text-xs font-medium text-zinc-400 hover:text-zinc-200 disabled:opacity-40 rounded-lg cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={onHideOnly}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-100 border border-zinc-700 rounded-lg cursor-pointer transition-colors"
          >
            {busyAction === 'hide' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <EyeOff className="w-3.5 h-3.5" />
            )}
            <span>Hide</span>
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={onDeleteAndHide}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-rose-600 hover:bg-rose-500 disabled:opacity-50 text-white rounded-lg cursor-pointer transition-colors"
          >
            {busyAction === 'delete' ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Trash2 className="w-3.5 h-3.5" />
            )}
            <span>Delete and Hide</span>
          </button>
        </div>
      </div>
    </div>
  );
};
