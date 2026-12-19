import React, { Suspense } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Image as ImageIcon,
  Loader2,
  Lock,
  Paperclip,
  RotateCcw,
  Save,
  Send,
  X,
} from 'lucide-react';
import type { ImageRecord } from '../../../shared/types.ts';
import type {
  CivitaiArticleAttachment,
  CivitaiArticleCoverImage,
  CivitaiArticleDetail,
} from '../../../shared/apiTypes.ts';
import { lazyNamed } from '../../../utils/lazyWithRetry.ts';
import { useCivitaiRedDomain } from '../civitaiDomainPref.ts';
import type {
  ArticleEditorMode,
  ArticleInsertImageSignal,
  ArticleSaveResult,
} from './useCivitaiArticlesEditor.ts';

const CivitaiRichTextEditor = lazyNamed(
  () => import('../CivitaiRichTextEditor.tsx'),
  'CivitaiRichTextEditor'
);

interface CivitaiArticleEditorFormProps {
  mode: ArticleEditorMode;
  loadedArticle: CivitaiArticleDetail | null;
  isEditingPublished: boolean;
  title: string;
  onTitleChange: (value: string) => void;
  tagsInput: string;
  onTagsInputChange: (value: string) => void;
  nsfw: boolean;
  onNsfwChange: (value: boolean) => void;
  content: string;
  onContentChange: (value: string) => void;
  localCoverImage: ImageRecord | null;
  existingCoverImage: CivitaiArticleCoverImage | null;
  onOpenCoverPicker: () => void;
  onClearCoverImage: () => void;
  onOpenInlinePicker: () => void;
  existingAttachments: CivitaiArticleAttachment[];
  preservedCount: number;
  missingPreservedCount: number;
  onReloadOriginal: (articleId: number) => void;
  isUploadingInline: boolean;
  inlineUploadError: string | null;
  insertImageSignal: ArticleInsertImageSignal | null;
  isSaving: boolean;
  saveError: string | null;
  saveResult: ArticleSaveResult | null;
  onSubmit: (targetStatus: 'Draft' | 'Published') => void;
}

/**
 * Unified article composer form covering metadata fields, cover image picker,
 * preserved-block safeguards, rich TipTap editor, save feedback, and publish actions.
 */
export const CivitaiArticleEditorForm: React.FC<CivitaiArticleEditorFormProps> = ({
  mode,
  loadedArticle,
  isEditingPublished,
  title,
  onTitleChange,
  tagsInput,
  onTagsInputChange,
  nsfw,
  onNsfwChange,
  content,
  onContentChange,
  localCoverImage,
  existingCoverImage,
  onOpenCoverPicker,
  onClearCoverImage,
  onOpenInlinePicker,
  existingAttachments,
  preservedCount,
  missingPreservedCount,
  onReloadOriginal,
  isUploadingInline,
  inlineUploadError,
  insertImageSignal,
  isSaving,
  saveError,
  saveResult,
  onSubmit,
}) => {
  const { resolveUrl } = useCivitaiRedDomain();

  return (
    <div className="space-y-4">
      {/* Title, Tags & NSFW */}
      <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
        <div className="md:col-span-6">
          <label className="block text-[11px] text-zinc-400 mb-1">
            Article Title <span className="text-rose-400">*</span>
          </label>
          <input
            type="text"
            disabled={isSaving}
            value={title}
            onChange={(e) => onTitleChange(e.target.value)}
            placeholder="e.g. Training Realistic Character LoRAs with ComfyUI"
            className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-indigo-500 focus:outline-none text-xs text-zinc-100 placeholder:text-zinc-500"
          />
        </div>

        <div className="md:col-span-4">
          <label className="block text-[11px] text-zinc-400 mb-1">
            Tags <span className="text-zinc-500">(comma-separated)</span>
          </label>
          <input
            type="text"
            disabled={isSaving}
            value={tagsInput}
            onChange={(e) => onTagsInputChange(e.target.value)}
            placeholder="guide, comfyui, lora"
            className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-indigo-500 focus:outline-none text-xs text-zinc-100 placeholder:text-zinc-500"
          />
        </div>

        <div className="md:col-span-2 flex items-end pb-1.5">
          <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer select-none">
            <input
              type="checkbox"
              disabled={isSaving}
              checked={nsfw}
              onChange={(e) => onNsfwChange(e.target.checked)}
              className="rounded border-zinc-700 bg-zinc-950 text-indigo-500 focus:ring-indigo-500"
            />
            <span>NSFW / Mature</span>
          </label>
        </div>
      </div>

      {/* Cover Image Picker Row */}
      <div className="p-3 rounded-lg bg-zinc-950 border border-zinc-800 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          {localCoverImage ? (
            <img
              src={localCoverImage.thumbnailUrl || `/api/images/${localCoverImage.id}/thumbnail`}
              alt={localCoverImage.filename}
              className="w-16 h-11 rounded-md object-cover border border-indigo-500/50 bg-zinc-900 shrink-0"
            />
          ) : existingCoverImage?.url ? (
            <img
              src={existingCoverImage.url}
              alt="Current article cover"
              referrerPolicy="no-referrer"
              className="w-16 h-11 rounded-md object-cover border border-zinc-700 bg-zinc-900 shrink-0"
            />
          ) : (
            <div className="w-16 h-11 rounded-md border border-dashed border-zinc-700 bg-zinc-900/70 flex items-center justify-center shrink-0">
              <ImageIcon className="w-4 h-4 text-zinc-600" />
            </div>
          )}

          <div className="min-w-0">
            <div className="text-xs font-medium text-zinc-200">Cover Image</div>
            <div className="text-[11px] text-zinc-400 truncate">
              {localCoverImage
                ? `Selected from gallery: ${localCoverImage.filename} (uploads on save)`
                : existingCoverImage?.url
                ? 'Using current Civitai cover image'
                : 'Optional — pick an image from your Couchy gallery'}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={isSaving}
            onClick={onOpenCoverPicker}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 hover:border-indigo-500/60 text-zinc-200 text-[11px] font-medium cursor-pointer disabled:opacity-50"
          >
            <ImageIcon className="w-3.5 h-3.5 text-indigo-300" />
            <span>{localCoverImage || existingCoverImage ? 'Change Cover' : 'Choose from Gallery'}</span>
          </button>
          {(localCoverImage || existingCoverImage) && (
            <button
              type="button"
              disabled={isSaving}
              onClick={onClearCoverImage}
              title="Clear cover image"
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-rose-500/40 text-zinc-400 hover:text-rose-300 text-[11px] cursor-pointer disabled:opacity-50"
            >
              <X className="w-3.5 h-3.5" />
              <span>Clear</span>
            </button>
          )}
        </div>
      </div>

      {/* Article Rich-Text Body */}
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label className="block text-[11px] text-zinc-400">
            Article Content <span className="text-rose-400">*</span>
          </label>
          {existingAttachments.length > 0 && (
            <span className="inline-flex items-center gap-1 text-[11px] text-zinc-400">
              <Paperclip className="w-3 h-3 text-indigo-400" />
              <span>
                {existingAttachments.length}{' '}
                {existingAttachments.length === 1 ? 'file attachment' : 'file attachments'} preserved
              </span>
            </span>
          )}
        </div>

        {preservedCount > 0 && missingPreservedCount === 0 && (
          <div className="px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-[11px] text-zinc-300 flex items-center gap-2">
            <Lock className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
            <span>
              Preserving{' '}
              <strong className="font-mono tabular-nums text-zinc-100">
                {preservedCount}
              </strong>{' '}
              Civitai media/widget {preservedCount === 1 ? 'block' : 'blocks'} — editing text keeps them intact on save.
            </span>
          </div>
        )}

        {missingPreservedCount > 0 && (
          <div className="px-3 py-2 rounded-lg bg-amber-500/10 border border-amber-500/35 text-[11px] text-amber-200 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
              <span>
                {missingPreservedCount} preserved Civitai{' '}
                {missingPreservedCount === 1 ? 'block was' : 'blocks were'} removed from the editor. Use Undo or reload if you want to keep all original media/widgets.
              </span>
            </div>
            {loadedArticle && (
              <button
                type="button"
                onClick={() => onReloadOriginal(loadedArticle.id)}
                className="inline-flex items-center gap-1 px-2 py-1 rounded bg-zinc-900 border border-amber-500/40 text-amber-200 hover:text-amber-100 cursor-pointer whitespace-nowrap shrink-0"
              >
                <RotateCcw className="w-3 h-3" />
                <span>Reload Original</span>
              </button>
            )}
          </div>
        )}

        <Suspense
          fallback={
            <div className="min-h-[260px] rounded-lg bg-zinc-950 border border-zinc-800 flex items-center justify-center gap-2 text-xs text-zinc-400">
              <Loader2 className="w-4 h-4 text-indigo-400 animate-spin" />
              <span>Loading rich-text editor…</span>
            </div>
          }
        >
          <CivitaiRichTextEditor
            value={content}
            disabled={isSaving}
            onChange={onContentChange}
            placeholder="Write your article using headings, lists, links, code blocks, and inline gallery images…"
            onRequestInsertImage={onOpenInlinePicker}
            isUploadingImage={isUploadingInline}
            insertImageSignal={insertImageSignal}
            editorClassName="civitai-rich-editor-tall"
          />
        </Suspense>
        {inlineUploadError && (
          <div className="px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-200 flex items-center gap-2 text-[11px]">
            <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
            <span>{inlineUploadError}</span>
          </div>
        )}
        <p className="text-[11px] text-zinc-500">
          Tip: Save as Draft first if you want to preview or add Civitai-only widgets (like Model embeds or Image Carousels) on Civitai before publishing.
        </p>
      </div>

      {/* Save Error / Success Feedback */}
      {saveError && (
        <div className="px-3.5 py-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
          <span>{saveError}</span>
        </div>
      )}

      {saveResult && (
        <div className="px-3.5 py-2.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>
              Article #{saveResult.id} saved as{' '}
              <strong className="font-medium text-emerald-100">{saveResult.status}</strong> on Civitai.
            </span>
          </div>
          <div className="flex items-center gap-2">
            <a
              href={resolveUrl(saveResult.url)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-950/70 border border-emerald-500/30 hover:border-emerald-400/60 text-emerald-200 text-[11px]"
            >
              <span>Open Article</span>
              <ExternalLink className="w-3 h-3" />
            </a>
            <a
              href={resolveUrl(saveResult.editUrl)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-950/70 border border-emerald-500/30 hover:border-emerald-400/60 text-emerald-200 text-[11px]"
            >
              <span>Edit on Civitai</span>
              <ExternalLink className="w-3 h-3" />
            </a>
          </div>
        </div>
      )}

      {/* Footer Action Buttons */}
      <div className="pt-2 border-t border-zinc-800/80 flex flex-wrap items-center justify-between gap-3">
        <div className="text-[11px] text-zinc-500">
          {mode === 'edit_existing' && loadedArticle
            ? `Editing article #${loadedArticle.id}`
            : 'Defaults to saving a private Civitai draft.'}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isEditingPublished ? (
            <>
              <button
                type="button"
                disabled={isSaving || isUploadingInline}
                onClick={() => onSubmit('Draft')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-zinc-950 border border-zinc-700 hover:border-zinc-600 text-zinc-200 font-medium cursor-pointer disabled:opacity-50"
              >
                <Save className="w-3.5 h-3.5" />
                <span>Save as Draft</span>
              </button>
              <button
                type="button"
                disabled={isSaving || isUploadingInline}
                onClick={() => onSubmit('Published')}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer disabled:opacity-50"
              >
                {isSaving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                <span>{isSaving ? 'Saving…' : 'Save Published Changes'}</span>
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                disabled={isSaving || isUploadingInline}
                onClick={() => onSubmit('Published')}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-zinc-950 border border-zinc-700 hover:border-indigo-500/60 text-zinc-200 hover:text-indigo-200 font-medium cursor-pointer disabled:opacity-50"
              >
                <Send className="w-3.5 h-3.5" />
                <span>Publish on Civitai</span>
              </button>
              <button
                type="button"
                disabled={isSaving || isUploadingInline}
                onClick={() => onSubmit('Draft')}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer disabled:opacity-50"
              >
                {isSaving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Save className="w-3.5 h-3.5" />
                )}
                <span>{isSaving ? 'Saving…' : 'Save Draft'}</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
