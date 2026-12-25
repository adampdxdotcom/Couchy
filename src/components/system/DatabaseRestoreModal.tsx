import React, { useEffect } from 'react';
import { AlertTriangle, Loader2, RotateCcw, ShieldCheck, X } from 'lucide-react';
import type { DatabaseBackupEntry } from '../../shared/apiTypes.ts';

export type PendingRestoreTarget =
  | { kind: 'snapshot'; backup: DatabaseBackupEntry }
  | { kind: 'upload'; file: File };

interface DatabaseRestoreModalProps {
  target: PendingRestoreTarget | null;
  isRestoring: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: () => Promise<void>;
}

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${(bytes / 1024).toFixed(1)} KB`;
}

/**
 * Confirmation dialog shown before swapping the live SQLite database from
 * either a stored snapshot or an uploaded `.db` file.
 */
export const DatabaseRestoreModal: React.FC<DatabaseRestoreModalProps> = ({
  target,
  isRestoring,
  error,
  onCancel,
  onConfirm,
}) => {
  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isRestoring) {
        onCancel();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [target, isRestoring, onCancel]);

  if (!target) return null;

  const displayName = target.kind === 'snapshot' ? target.backup.filename : target.file.name;
  const displaySize = target.kind === 'snapshot' ? target.backup.sizeBytes : target.file.size;
  const displaySubtitle =
    target.kind === 'snapshot'
      ? `Stored snapshot · ${formatSize(displaySize)} · ${target.backup.createdAt.slice(0, 19)}`
      : `Uploaded file · ${formatSize(displaySize)}`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-xs p-4"
      onClick={() => {
        if (!isRestoring) onCancel();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="db-restore-modal-title"
        className="w-full max-w-lg bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl p-5 space-y-4 text-xs"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-400">
              <AlertTriangle className="w-4 h-4" />
            </div>
            <div>
              <h3 id="db-restore-modal-title" className="text-sm font-display font-semibold text-zinc-100">
                Restore SQLite Database?
              </h3>
              <p className="text-zinc-400 mt-0.5">
                This will replace the active database with the selected backup.
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={isRestoring}
            onClick={onCancel}
            aria-label="Close restore confirmation"
            className="p-1 text-zinc-400 hover:text-zinc-200 disabled:opacity-40 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="bg-zinc-950 border border-zinc-800 rounded-lg px-3.5 py-2.5 font-mono space-y-1">
          <div className="text-zinc-100 break-all">{displayName}</div>
          <div className="text-zinc-400 text-[11px]">{displaySubtitle}</div>
        </div>

        <ul className="space-y-1.5 text-zinc-300 leading-relaxed list-disc pl-4">
          <li>
            Restores database state (ratings, tags, prompts, characters, workflows, presets, settings,
            and Civitai history). Image and model files on disk are not modified.
          </li>
          <li>
            An automatic <span className="font-mono text-zinc-100">pre-restore</span> safety backup
            of your current database is saved first, and Couchy will roll back automatically if
            anything fails.
          </li>
          <li>
            The page will reload after restoring, and you may be asked to sign in again if
            authentication is enabled.
          </li>
        </ul>

        <div className="flex items-center gap-2 text-emerald-400/90 bg-emerald-500/10 border border-emerald-500/25 rounded-lg px-3 py-2">
          <ShieldCheck className="w-4 h-4 shrink-0" />
          <span>SQLite integrity and schema compatibility are verified before replacing live data.</span>
        </div>

        {isRestoring && (
          <div className="flex items-center gap-2 text-amber-300 bg-amber-500/10 border border-amber-500/25 rounded-lg px-3 py-2">
            <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
            <span>Waiting for any active library scan to finish, then swapping the database…</span>
          </div>
        )}

        {error && (
          <div className="p-3 rounded-lg bg-red-500/15 border border-red-500/40 text-red-200 leading-relaxed">
            {error}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={isRestoring}
            onClick={onCancel}
            className="px-3.5 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-medium disabled:opacity-50 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isRestoring}
            onClick={() => void onConfirm()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-medium disabled:opacity-60 cursor-pointer"
          >
            {isRestoring ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Restoring…</span>
              </>
            ) : (
              <>
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Confirm &amp; Restore</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
