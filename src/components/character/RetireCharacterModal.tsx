import React, { useEffect, useState } from 'react';
import { AlertTriangle, Archive, HardDrive, Loader2, ShieldCheck, X } from 'lucide-react';
import { api } from '../../api/client.ts';
import type { CharacterRetirePreview } from '../../shared/types.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';

interface RetireCharacterModalProps {
  isOpen: boolean;
  characterId: number;
  characterName: string;
  onClose: () => void;
  onConfirm: (deleteLoraFiles: boolean) => Promise<void>;
}

function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 B';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

/**
 * Confirmation modal displaying exclusive vs shared LoRAs, disk savings, and redownload safety
 * before retiring a character profile.
 */
export const RetireCharacterModal: React.FC<RetireCharacterModalProps> = ({
  isOpen,
  characterId,
  characterName,
  onClose,
  onConfirm,
}) => {
  const [preview, setPreview] = useState<CharacterRetirePreview | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [deleteLoraFiles, setDeleteLoraFiles] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    setIsLoading(true);
    setLoadError(null);
    setPreview(null);
    api
      .getCharacterRetirePreview(characterId)
      .then((res) => {
        if (cancelled) return;
        setPreview(res.preview);
        // Default to deleting LoRA files only when disk files exist AND every exclusive LoRA can be re-downloaded
        setDeleteLoraFiles(
          res.preview.totalDeletableBytes > 0 && res.preview.allExclusiveCanRedownload
        );
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setLoadError(getErrorMessage(err, 'Failed to inspect character LoRAs.'));
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, characterId]);

  if (!isOpen) return null;

  const hasDeletableFiles = Boolean(preview && preview.totalDeletableBytes > 0);
  const missingRedownloadSources = Boolean(preview && !preview.allExclusiveCanRedownload);

  const handleConfirm = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await onConfirm(hasDeletableFiles ? deleteLoraFiles : false);
      onClose();
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={() => {
        if (!isSubmitting) onClose();
      }}
    >
      <div
        className="w-full max-w-lg bg-zinc-900 border border-zinc-800 rounded-2xl shadow-2xl overflow-hidden text-xs"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 px-5 py-4 border-b border-zinc-800">
          <div className="flex items-center gap-2.5 min-w-0">
            <Archive className="w-4 h-4 text-amber-400 shrink-0" />
            <h2 className="text-sm font-display font-semibold text-zinc-100 truncate">
              Retire {characterName}
            </h2>
          </div>
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            aria-label="Close modal"
            className="p-1 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 max-h-[70vh] overflow-y-auto">
          <p className="text-zinc-300 leading-relaxed">
            Retiring hides <span className="font-medium text-zinc-100">{characterName}</span> from
            the active Characters roster, generation pickers, and LoRA Explorer. Clicking their name
            in the gallery will filter to their photos instead of opening their profile. All{' '}
            <span className="font-mono text-zinc-100">
              {preview?.confirmedImageCount ?? 0}
            </span>{' '}
            photos stay untouched, and you can reactivate them anytime from{' '}
            <span className="text-zinc-100 font-medium">Characters → Retired</span>.
          </p>

          {isLoading ? (
            <div className="flex items-center justify-center gap-2 py-6 text-zinc-400">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
              <span>Checking associated LoRA files…</span>
            </div>
          ) : loadError ? (
            <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-200 flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
              <span>{loadError}</span>
            </div>
          ) : preview ? (
            <>
              {preview.exclusiveLoras.length > 0 ? (
                <div className="space-y-2">
                  <div className="text-[11px] font-medium text-zinc-400">
                    Associated Character LoRA(s) to Hide ({preview.exclusiveLoras.length})
                  </div>
                  <div className="divide-y divide-zinc-800/70 bg-zinc-950 border border-zinc-800 rounded-lg overflow-hidden">
                    {preview.exclusiveLoras.map((lora) => (
                      <div key={lora.filename} className="px-3 py-2 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-mono text-[11px] text-zinc-200 truncate" title={lora.filename}>
                            {lora.filename}
                          </div>
                          <div className="text-[10px] text-zinc-500 mt-0.5 flex items-center gap-2">
                            <span>
                              {lora.isInstalledOnDisk ? formatBytes(lora.fileSizeBytes) : 'Not on disk'}
                            </span>
                            <span>·</span>
                            {lora.canRedownload ? (
                              <span className="inline-flex items-center gap-1 text-emerald-400">
                                <ShieldCheck className="w-3 h-3" />
                                Redownloadable ({lora.provider === 'huggingface' ? 'Hugging Face' : 'Civitai'})
                              </span>
                            ) : (
                              <span className="text-amber-400">No saved download source</span>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                <div className="px-3 py-2.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-400 text-[11px]">
                  No exclusive character LoRA files will be affected.
                </div>
              )}

              {preview.sharedOrSkippedLoras.length > 0 && (
                <div className="px-3 py-2.5 rounded-lg bg-zinc-950/70 border border-zinc-800/80 text-[11px] text-zinc-400 space-y-1">
                  <div className="font-medium text-zinc-300">
                    Kept active ({preview.sharedOrSkippedLoras.length})
                  </div>
                  {preview.sharedOrSkippedLoras.map((lora) => (
                    <div key={lora.filename} className="truncate">
                      <span className="font-mono text-zinc-300">{lora.filename}</span>
                      {lora.isSharedWithOtherActiveCharacter
                        ? ` — shared with ${lora.sharedCharacterNames.join(', ')}`
                        : ' — non-character LoRA'}
                    </div>
                  ))}
                </div>
              )}

              {hasDeletableFiles && (
                <div className="space-y-2 pt-1">
                  <label className="flex items-start gap-2.5 p-3 rounded-lg bg-zinc-950 border border-zinc-800 cursor-pointer hover:border-zinc-700 transition-colors">
                    <input
                      type="checkbox"
                      checked={deleteLoraFiles}
                      onChange={(e) => setDeleteLoraFiles(e.target.checked)}
                      className="mt-0.5 rounded border-zinc-700 bg-zinc-900 text-amber-500"
                    />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-1.5 font-medium text-zinc-200">
                        <HardDrive className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                        <span>
                          Delete LoRA file(s) from disk ({formatBytes(preview.totalDeletableBytes)})
                        </span>
                      </div>
                      <p className="text-[11px] text-zinc-400">
                        Keeps Civitai/Hugging Face download metadata so Reactivate can re-download
                        automatically later.
                      </p>
                    </div>
                  </label>

                  {missingRedownloadSources && deleteLoraFiles && (
                    <div className="p-2.5 rounded-lg bg-amber-500/10 border border-amber-500/35 text-amber-200 flex items-start gap-2 text-[11px]">
                      <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <span>
                        One or more LoRAs do not have a saved Civitai or Hugging Face URL. Deleting
                        them cannot be undone automatically by Reactivate.
                      </span>
                    </div>
                  )}
                </div>
              )}
            </>
          ) : null}
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-zinc-800 bg-zinc-950/60">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={onClose}
            className="px-3.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-zinc-300 cursor-pointer disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isLoading || isSubmitting || Boolean(loadError)}
            onClick={handleConfirm}
            className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-40 text-white font-medium cursor-pointer"
          >
            {isSubmitting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Archive className="w-3.5 h-3.5" />
            )}
            <span>{isSubmitting ? 'Retiring…' : 'Retire Character'}</span>
          </button>
        </div>
      </div>
    </div>
  );
};
