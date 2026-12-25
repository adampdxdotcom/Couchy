import React, { useRef, useState } from 'react';
import {
  Database,
  Download,
  RotateCcw,
  ShieldCheck,
  Upload,
} from 'lucide-react';
import { api } from '../../api/client.ts';
import type { DatabaseBackupEntry } from '../../shared/apiTypes.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';
import {
  DatabaseRestoreModal,
  type PendingRestoreTarget,
} from './DatabaseRestoreModal.tsx';

interface DatabaseBackupSectionProps {
  integrityOk: boolean;
  backups: DatabaseBackupEntry[];
  onCreateBackup: () => Promise<void>;
  onRestoreSnapshot: (filename: string) => Promise<void>;
  onRestoreUpload: (file: File) => Promise<void>;
}

function formatBackupSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export const DatabaseBackupSection: React.FC<DatabaseBackupSectionProps> = ({
  integrityOk,
  backups,
  onCreateBackup,
  onRestoreSnapshot,
  onRestoreUpload,
}) => {
  const latestBackup = backups[0] ?? null;
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingTarget, setPendingTarget] = useState<PendingRestoreTarget | null>(null);
  const [isRestoring, setIsRestoring] = useState(false);
  const [restoreError, setRestoreError] = useState<string | null>(null);

  const handleUploadFileSelected = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setRestoreError(null);
    setPendingTarget({ kind: 'upload', file });
  };

  const handleOpenSnapshotRestore = (backup: DatabaseBackupEntry) => {
    setRestoreError(null);
    setPendingTarget({ kind: 'snapshot', backup });
  };

  const handleConfirmRestore = async () => {
    if (!pendingTarget || isRestoring) return;
    setIsRestoring(true);
    setRestoreError(null);
    try {
      if (pendingTarget.kind === 'snapshot') {
        await onRestoreSnapshot(pendingTarget.backup.filename);
      } else {
        await onRestoreUpload(pendingTarget.file);
      }
      setPendingTarget(null);
    } catch (err: unknown) {
      setRestoreError(getErrorMessage(err, 'Database restore failed.'));
    } finally {
      setIsRestoring(false);
    }
  };

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-5 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Database className="w-4 h-4 text-indigo-400" />
          <h2 className="text-sm font-display font-semibold text-zinc-100">
            Database Backup &amp; Restore
          </h2>
        </div>
        <span className="inline-flex items-center gap-1 text-emerald-400 font-mono">
          <ShieldCheck className="w-4 h-4" />
          <span>SQLite Integrity: {integrityOk ? 'Verified OK' : 'Warning'}</span>
        </span>
      </div>

      <p className="text-zinc-400 leading-relaxed">
        Snapshots capture the entire SQLite database—including gallery metadata, ratings,
        characters, workflows, presets, settings, and Civitai analytics history—into a standalone{' '}
        <span className="font-mono text-zinc-300">.db</span> file.
      </p>

      <input
        ref={uploadInputRef}
        type="file"
        accept=".db,application/x-sqlite3,application/vnd.sqlite3"
        onChange={handleUploadFileSelected}
        className="hidden"
      />

      <div className="flex flex-wrap items-center gap-2.5 pt-1">
        <button
          type="button"
          disabled={isRestoring}
          onClick={onCreateBackup}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-indigo-600 hover:bg-indigo-500 text-white font-medium rounded-lg disabled:opacity-50 cursor-pointer"
        >
          <Database className="w-3.5 h-3.5" />
          <span>Create SQLite Backup Now</span>
        </button>

        {latestBackup ? (
          <a
            href={api.getBackupDownloadUrl(latestBackup.filename)}
            download={latestBackup.filename}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 font-medium rounded-lg"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download Latest (.db)</span>
          </a>
        ) : (
          <button
            type="button"
            disabled
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-zinc-800/60 text-zinc-500 font-medium rounded-lg cursor-not-allowed"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Download Latest (.db)</span>
          </button>
        )}

        <button
          type="button"
          disabled={isRestoring}
          onClick={() => uploadInputRef.current?.click()}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 font-medium rounded-lg disabled:opacity-50 cursor-pointer"
        >
          <Upload className="w-3.5 h-3.5" />
          <span>Restore Backup (.db)</span>
        </button>
      </div>

      {/* Existing Backups List */}
      <div className="space-y-2 pt-2">
        <span className="font-medium text-zinc-300 block">
          Stored Database Snapshots ({backups.length})
        </span>
        {backups.length === 0 ? (
          <p className="text-zinc-500">No snapshots created yet.</p>
        ) : (
          <div className="max-h-56 overflow-y-auto space-y-1.5">
            {backups.map((b) => (
              <div
                key={b.filename}
                className="flex items-center justify-between gap-3 bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2"
              >
                <div className="min-w-0 flex-1 flex items-center justify-between gap-3 font-mono">
                  <span className="text-zinc-200 truncate">{b.filename}</span>
                  <span className="text-zinc-400 shrink-0">
                    {formatBackupSize(b.sizeBytes)} · {b.createdAt.slice(0, 19)}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <a
                    href={api.getBackupDownloadUrl(b.filename)}
                    download={b.filename}
                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-zinc-800 hover:bg-zinc-700 text-zinc-100 rounded-md font-medium"
                  >
                    <Download className="w-3 h-3" />
                    <span>Download</span>
                  </a>
                  <button
                    type="button"
                    disabled={isRestoring}
                    onClick={() => handleOpenSnapshotRestore(b)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-zinc-900 hover:bg-amber-600/20 border border-zinc-700 hover:border-amber-500/50 text-zinc-200 hover:text-amber-200 rounded-md font-medium disabled:opacity-50 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>Restore</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <DatabaseRestoreModal
        target={pendingTarget}
        isRestoring={isRestoring}
        error={restoreError}
        onCancel={() => {
          setPendingTarget(null);
          setRestoreError(null);
        }}
        onConfirm={handleConfirmRestore}
      />
    </div>
  );
};
