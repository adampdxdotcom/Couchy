import React from 'react';
import { AlertTriangle, ExternalLink, Plus, X } from 'lucide-react';
import { formatScheduledLabel } from './CivitaiPostScheduleControls.tsx';
import { useCivitaiRedDomain } from '../civitai/civitaiDomainPref.ts';
import type {
  CivitaiDomain,
  CivitaiDraftRecord,
  CivitaiModelVersionCandidate,
  CivitaiShareScope,
} from '../../shared/apiTypes.ts';

interface CivitaiDraftFormFieldsProps {
  shareScope: CivitaiShareScope;
  title: string;
  detail: string;
  tags: string[];
  tagInput: string;
  modelVersionId: number | '';
  targetDomain: CivitaiDomain;
  activeCandidates: CivitaiModelVersionCandidate[];
  existingDrafts: CivitaiDraftRecord[];
  isSubmitting: boolean;
  errorMsg: string | null;
  needsJpegFallback: boolean;
  onChangeTitle: (value: string) => void;
  onChangeDetail: (value: string) => void;
  onChangeModelVersion: (value: number | '') => void;
  onChangeDomain: (value: CivitaiDomain) => void;
  onChangeTagInput: (value: string) => void;
  onAddTag: () => void;
  onRemoveTag: (tag: string) => void;
  onRetryJpegFallback: () => void;
}

/**
 * Editable Civitai draft form fields, previously shared post history, and error/JPEG retry callout.
 */
export const CivitaiDraftFormFields: React.FC<CivitaiDraftFormFieldsProps> = ({
  shareScope,
  title,
  detail,
  tags,
  tagInput,
  modelVersionId,
  targetDomain,
  activeCandidates,
  existingDrafts,
  isSubmitting,
  errorMsg,
  needsJpegFallback,
  onChangeTitle,
  onChangeDetail,
  onChangeModelVersion,
  onChangeDomain,
  onChangeTagInput,
  onAddTag,
  onRemoveTag,
  onRetryJpegFallback,
}) => {
  const { resolveUrl } = useCivitaiRedDomain();

  return (
    <>
      <div className="space-y-3">
        <div className="space-y-1">
          <label
            htmlFor="civitai-draft-title"
            className="block text-[11px] font-medium text-zinc-300"
          >
            Draft Title
          </label>
          <input
            id="civitai-draft-title"
            type="text"
            value={title}
            disabled={isSubmitting}
            onChange={(e) => onChangeTitle(e.target.value)}
            placeholder="Optional post title"
            className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 focus:outline-none focus:border-indigo-500 disabled:opacity-60"
          />
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="space-y-1 sm:col-span-2">
            <label
              htmlFor="civitai-draft-model"
              className="block text-[11px] font-medium text-zinc-300"
            >
              Primary Model Version
            </label>
            <select
              id="civitai-draft-model"
              value={modelVersionId}
              disabled={isSubmitting}
              onChange={(e) =>
                onChangeModelVersion(e.target.value === '' ? '' : Number(e.target.value))
              }
              className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 focus:outline-none focus:border-indigo-500 disabled:opacity-60"
            >
              <option value="">None (do not link a primary model version)</option>
              {activeCandidates.map((cand) => (
                <option key={cand.modelVersionId} value={cand.modelVersionId}>
                  {cand.label} (#{cand.modelVersionId} · {cand.domain})
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <label
              htmlFor="civitai-draft-domain"
              className="block text-[11px] font-medium text-zinc-300"
            >
              Civitai Domain
            </label>
            <select
              id="civitai-draft-domain"
              value={targetDomain}
              disabled={isSubmitting}
              onChange={(e) =>
                onChangeDomain(e.target.value === 'civitai.red' ? 'civitai.red' : 'civitai.com')
              }
              className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 focus:outline-none focus:border-indigo-500 disabled:opacity-60"
            >
              <option value="civitai.com">civitai.com</option>
              <option value="civitai.red">civitai.red (Mature)</option>
            </select>
          </div>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="civitai-draft-tag-input"
            className="block text-[11px] font-medium text-zinc-300"
          >
            Post Tags ({tags.length})
          </label>
          <div className="flex flex-wrap gap-1.5">
            {tags.map((t) => (
              <span
                key={t}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-zinc-950 border border-zinc-800 text-zinc-200 text-[11px]"
              >
                <span>{t}</span>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={() => onRemoveTag(t)}
                  className="text-zinc-500 hover:text-rose-400 cursor-pointer"
                  aria-label={`Remove tag ${t}`}
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <input
              id="civitai-draft-tag-input"
              type="text"
              value={tagInput}
              disabled={isSubmitting}
              onChange={(e) => onChangeTagInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  onAddTag();
                }
              }}
              placeholder="Add tag and press Enter..."
              className="flex-1 px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 focus:outline-none focus:border-indigo-500 disabled:opacity-60"
            />
            <button
              type="button"
              disabled={isSubmitting || !tagInput.trim()}
              onClick={onAddTag}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 cursor-pointer disabled:opacity-40 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>Add</span>
            </button>
          </div>
        </div>

        <div className="space-y-1">
          <label
            htmlFor="civitai-draft-detail"
            className="block text-[11px] font-medium text-zinc-300"
          >
            Description (Prompt)
          </label>
          <textarea
            id="civitai-draft-detail"
            rows={4}
            value={detail}
            disabled={isSubmitting}
            onChange={(e) => onChangeDetail(e.target.value)}
            placeholder="Optional post description"
            className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 focus:outline-none focus:border-indigo-500 leading-relaxed disabled:opacity-60"
          />
        </div>
      </div>

      {/* Prior Draft & Published History */}
      {existingDrafts.length > 0 && (
        <div className="pt-2 border-t border-zinc-800/80 space-y-1.5">
          <div className="text-[11px] font-medium text-zinc-400">
            Previously Shared Posts for This Image
          </div>
          <div className="space-y-1">
            {existingDrafts.slice(0, 3).map((d) => {
              const targetUrl = resolveUrl(d.publishedUrl || d.draftUrl);
              const domainLabel = targetUrl.includes('civitai.red') ? 'civitai.red' : 'civitai.com';
              const isPub = d.status === 'published';
              const isScheduled = d.status === 'scheduled';
              const schedLabel = isScheduled ? formatScheduledLabel(d.scheduledAt) : '';
              return (
                <div
                  key={d.id}
                  className="flex items-center justify-between gap-2 text-[11px] text-zinc-300 bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5"
                >
                  <span className="truncate font-mono tabular-nums">
                    <span
                      className={
                        isPub
                          ? 'text-emerald-400'
                          : isScheduled
                          ? 'text-violet-400'
                          : 'text-sky-400'
                      }
                    >
                      {isPub ? 'Published' : isScheduled ? 'Scheduled' : 'Draft'}
                    </span>{' '}
                    · Post #{d.civitaiPostId} · {domainLabel}
                    {isScheduled && schedLabel ? ` · ${schedLabel}` : ''}
                    {isPub && (d.reactionCount > 0 || d.commentCount > 0)
                      ? ` · ${d.reactionCount} likes · ${d.commentCount} comments`
                      : ''}
                  </span>
                  <a
                    href={targetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-indigo-400 hover:text-indigo-300 whitespace-nowrap shrink-0"
                  >
                    <span>{isPub ? 'View' : 'Open'}</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Error & Oversized PNG Fallback Callout */}
      {errorMsg && (
        <div className="bg-amber-950/35 border border-amber-500/40 rounded-lg p-3 space-y-2 text-[11px] text-amber-200">
          <div className="flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
          {needsJpegFallback && shareScope === 'single' && (
            <div className="pt-1">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={onRetryJpegFallback}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 text-white font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                <span>Retry as High-Quality JPEG + EXIF Metadata</span>
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
};
