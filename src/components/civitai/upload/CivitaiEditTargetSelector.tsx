import React, { useMemo } from 'react';
import { ExternalLink, Info, Loader2 } from 'lucide-react';
import type { CivitaiMyUploadModelItem } from '../../../shared/apiTypes.ts';
import type {
  CivitaiDraftModelItem,
  CivitaiModelEditDetailsResponse,
} from '../../../shared/civitaiUploadTypes.ts';
import { useCivitaiRedDomain } from '../civitaiDomainPref.ts';

interface CivitaiEditTargetSelectorProps {
  drafts: CivitaiDraftModelItem[];
  existingModels: CivitaiMyUploadModelItem[];
  selectedModelId: number | null;
  selectedVersionId: number | null;
  editDetails: CivitaiModelEditDetailsResponse | null;
  isLoadingDetails: boolean;
  loadError: string | null;
  disabled?: boolean;
  onSelectModel: (modelId: number) => void;
  onSelectVersion: (versionId: number) => void;
}

interface UnifiedModelOption {
  id: number;
  name: string;
  type: string;
  status: string;
  isDraftOrScheduled: boolean;
}

/**
 * Model & version picker for Edit Existing mode, merging Draft, Scheduled, and Published
 * Civitai models and directing destructive/file-swap operations to Civitai.
 */
export const CivitaiEditTargetSelector: React.FC<CivitaiEditTargetSelectorProps> = ({
  drafts,
  existingModels,
  selectedModelId,
  selectedVersionId,
  editDetails,
  isLoadingDetails,
  loadError,
  disabled = false,
  onSelectModel,
  onSelectVersion,
}) => {
  const { resolveUrl } = useCivitaiRedDomain();
  const options = useMemo<UnifiedModelOption[]>(() => {
    const map = new Map<number, UnifiedModelOption>();

    for (const d of drafts) {
      const id = Number(d.id);
      if (!Number.isInteger(id) || id <= 0) continue;
      map.set(id, {
        id,
        name: d.name,
        type: d.type,
        status: d.status || 'Draft',
        isDraftOrScheduled: true,
      });
    }

    for (const m of existingModels) {
      const id = Number(m.civitaiId);
      if (!Number.isInteger(id) || id <= 0 || map.has(id)) continue;
      map.set(id, {
        id,
        name: m.name,
        type: m.type,
        status: 'Published',
        isDraftOrScheduled: false,
      });
    }

    return Array.from(map.values()).sort((a, b) => {
      if (a.isDraftOrScheduled !== b.isDraftOrScheduled) {
        return a.isDraftOrScheduled ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });
  }, [drafts, existingModels]);

  const inputClass =
    'w-full px-2.5 py-2 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-indigo-500 focus:outline-none text-xs text-zinc-100 disabled:opacity-50';

  return (
    <div className="space-y-2.5">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div className="md:col-span-2">
          <label className="block text-[11px] font-medium text-zinc-300 mb-1.5">
            Existing Civitai Model (Draft or Published) <span className="text-rose-400">*</span>
          </label>
          <select
            disabled={disabled}
            value={selectedModelId ? String(selectedModelId) : ''}
            onChange={(e) => {
              const id = Number(e.target.value);
              if (Number.isInteger(id) && id > 0) onSelectModel(id);
            }}
            className={inputClass}
          >
            <option value="">Select a model to edit…</option>
            {options.map((opt) => (
              <option key={opt.id} value={String(opt.id)}>
                [{opt.status}] {opt.name} (#{opt.id} · {opt.type})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-medium text-zinc-300 mb-1.5">
            Version to Edit
          </label>
          <select
            disabled={disabled || isLoadingDetails || !editDetails || editDetails.versions.length === 0}
            value={selectedVersionId ? String(selectedVersionId) : ''}
            onChange={(e) => {
              const vid = Number(e.target.value);
              if (Number.isInteger(vid) && vid > 0) onSelectVersion(vid);
            }}
            className={inputClass}
          >
            {!editDetails || editDetails.versions.length === 0 ? (
              <option value="">
                {isLoadingDetails ? 'Loading versions…' : 'Select a model first'}
              </option>
            ) : (
              editDetails.versions.map((ver) => (
                <option key={ver.id} value={String(ver.id)}>
                  {ver.name} ({ver.status})
                </option>
              ))
            )}
          </select>
        </div>
      </div>

      {/* Loading / Error / Civitai Guardrail Notice */}
      {isLoadingDetails && (
        <div className="flex items-center gap-2 text-[11px] text-zinc-400">
          <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
          <span>Loading live model, version, and post details from Civitai…</span>
        </div>
      )}

      {loadError && (
        <div className="px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-[11px] text-rose-200">
          {loadError}
        </div>
      )}

      {editDetails && !isLoadingDetails && (
        <div className="px-3 py-2 rounded-lg bg-zinc-950/80 border border-zinc-800/80 flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-400">
          <div className="flex items-center gap-2 min-w-0">
            <Info className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
            <span>
              Editing <strong className="text-zinc-200 font-medium">{editDetails.status}</strong>{' '}
              model. To delete models/posts, replace weights, or remove existing images, use Civitai directly.
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {editDetails.post && (
              <a
                href={resolveUrl(editDetails.post.url)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-zinc-300 hover:text-zinc-100"
              >
                <span>Open Post</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
            <a
              href={resolveUrl(
                editDetails.status === 'Draft' ? editDetails.wizardUrl : editDetails.modelUrl
              )}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-indigo-300 hover:text-indigo-200 font-medium"
            >
              <span>Open on Civitai</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        </div>
      )}
    </div>
  );
};
