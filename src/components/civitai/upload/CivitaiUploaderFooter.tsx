import React from 'react';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  FileArchive,
  Loader2,
  Save,
  Send,
  Upload,
} from 'lucide-react';
import type {
  CivitaiDraftModelItem,
  CivitaiLocalLoraUploadCandidate,
  CivitaiModelEditDetailsResponse,
  CivitaiModelPublishMode,
  CivitaiModelUploadMode,
  CivitaiScheduledImagePostItem,
} from '../../../shared/civitaiUploadTypes.ts';
import { CivitaiScheduleCalendarPicker } from '../schedule/CivitaiScheduleCalendarPicker.tsx';
import { useCivitaiRedDomain } from '../civitaiDomainPref.ts';
import type { EditSaveSuccessState } from './civitaiUploaderFormMapper.ts';

interface CivitaiUploaderFooterProps {
  uploadMode: CivitaiModelUploadMode;
  publishMode: CivitaiModelPublishMode;
  scheduleLocalValue: string;
  drafts: CivitaiDraftModelItem[];
  scheduledImages?: CivitaiScheduledImagePostItem[];
  selectedLora: CivitaiLocalLoraUploadCandidate | null;
  editDetails: CivitaiModelEditDetailsResponse | null;
  editVersionId: number | null;
  sampleImageCount: number;
  isSubmitting: boolean;
  isLoadingEditDetails: boolean;
  validationError: string | null;
  editSaveSuccess: EditSaveSuccessState | null;
  onChangePublishMode: (mode: CivitaiModelPublishMode) => void;
  onChangeScheduleValue: (nextVal: string) => void;
}

/**
 * Renders submission status banners (edit success, warnings, validation errors)
 * alongside either the Edit Existing save bar or the Draft/Schedule/Publish controls.
 */
export const CivitaiUploaderFooter: React.FC<CivitaiUploaderFooterProps> = ({
  uploadMode,
  publishMode,
  scheduleLocalValue,
  drafts,
  scheduledImages = [],
  selectedLora,
  editDetails,
  editVersionId,
  sampleImageCount,
  isSubmitting,
  isLoadingEditDetails,
  validationError,
  editSaveSuccess,
  onChangePublishMode,
  onChangeScheduleValue,
}) => {
  const { resolveUrl } = useCivitaiRedDomain();
  const submitButtonLabel =
    publishMode === 'schedule'
      ? 'Upload & Schedule Release'
      : publishMode === 'publish'
      ? 'Upload & Publish Now'
      : 'Upload as Civitai Draft';

  return (
    <div className="pt-4 border-t border-zinc-800/80 space-y-3">
      {editSaveSuccess && (
        <div className="px-3 py-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
              <span>{editSaveSuccess.message}</span>
            </div>
            <div className="flex items-center gap-3 text-[11px]">
              <a
                href={resolveUrl(editSaveSuccess.modelUrl)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-emerald-300 hover:text-emerald-100 font-medium"
              >
                <span>View Model</span>
                <ExternalLink className="w-3 h-3" />
              </a>
              {editSaveSuccess.postUrl && (
                <a
                  href={resolveUrl(editSaveSuccess.postUrl)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-emerald-300 hover:text-emerald-100 font-medium"
                >
                  <span>View Post</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          </div>
          {editSaveSuccess.warnings.map((w, idx) => (
            <div key={idx} className="text-[11px] text-amber-200 pl-6">
              {w}
            </div>
          ))}
        </div>
      )}

      {validationError && (
        <div className="px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{validationError}</span>
        </div>
      )}

      {uploadMode === 'edit_existing' ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-[11px] text-zinc-400">
            {editDetails
              ? `Saves model, version, and post edits directly to Civitai while keeping status "${editDetails.status}".`
              : 'Choose an existing Civitai model above to load its details for editing.'}
          </span>

          <button
            type="submit"
            disabled={isSubmitting || isLoadingEditDetails || !editDetails || !editVersionId}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
          >
            {isSubmitting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Save className="w-4 h-4" />
            )}
            <span>
              {isSubmitting
                ? sampleImageCount > 0
                  ? 'Saving & Uploading Images…'
                  : 'Saving Changes…'
                : sampleImageCount > 0
                ? `Save & Append ${sampleImageCount} ${sampleImageCount === 1 ? 'Image' : 'Images'}`
                : 'Save Changes on Civitai'}
            </span>
          </button>
        </div>
      ) : (
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="space-y-2">
            <div className="text-[11px] font-medium text-zinc-300">Release Action</div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => onChangePublishMode('draft')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                  publishMode === 'draft'
                    ? 'bg-indigo-600/20 border-indigo-500/60 text-indigo-200 font-medium'
                    : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <FileArchive className="w-3.5 h-3.5" />
                <span>Save Draft</span>
              </button>

              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => onChangePublishMode('schedule')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                  publishMode === 'schedule'
                    ? 'bg-amber-500/15 border-amber-500/60 text-amber-200 font-medium'
                    : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <CalendarClock className="w-3.5 h-3.5" />
                <span>Schedule Release</span>
              </button>

              <button
                type="button"
                disabled={isSubmitting}
                onClick={() => onChangePublishMode('publish')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs cursor-pointer transition-colors ${
                  publishMode === 'publish'
                    ? 'bg-emerald-500/15 border-emerald-500/60 text-emerald-200 font-medium'
                    : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Send className="w-3.5 h-3.5" />
                <span>Publish Now</span>
              </button>
            </div>

            {publishMode === 'schedule' && (
              <div className="pt-1">
                <CivitaiScheduleCalendarPicker
                  value={scheduleLocalValue}
                  onChange={onChangeScheduleValue}
                  drafts={drafts}
                  scheduledImages={scheduledImages}
                  disabled={isSubmitting}
                />
              </div>
            )}
          </div>

          <button
            type="submit"
            disabled={isSubmitting || !selectedLora || !selectedLora.hasLocalFile}
            className="inline-flex items-center justify-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
          >
            {isSubmitting ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Upload className="w-4 h-4" />
            )}
            <span>{isSubmitting ? 'Starting Upload…' : submitButtonLabel}</span>
          </button>
        </div>
      )}
    </div>
  );
};
