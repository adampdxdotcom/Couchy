import React from 'react';
import { AlertTriangle, ArrowLeft, FileText, Plus, RefreshCw } from 'lucide-react';
import type { AppToastMessage, CharacterProfile } from '../../../shared/types.ts';
import { CivitaiArticleGalleryGrid } from './CivitaiArticleGalleryGrid.tsx';
import { CivitaiArticleGalleryPickerModal } from './CivitaiArticleGalleryPickerModal.tsx';
import { CivitaiArticleSelectorCard } from './CivitaiArticleSelectorCard.tsx';
import { CivitaiArticleEditorForm } from './CivitaiArticleEditorForm.tsx';
import {
  useCivitaiArticlesEditor,
  type PendingArticleDraftPayload,
} from './useCivitaiArticlesEditor.ts';

interface CivitaiArticlesSectionProps {
  characters: CharacterProfile[];
  onPushToast?: (text: string, type?: AppToastMessage['type']) => void;
  pendingDraft?: PendingArticleDraftPayload | null;
}

/**
 * Civitai Articles workspace defaulting to a visual card gallery of existing
 * Draft and Published articles, with New Article creation and rich-text editing.
 */
export const CivitaiArticlesSection: React.FC<CivitaiArticlesSectionProps> = ({
  characters,
  onPushToast,
  pendingDraft = null,
}) => {
  const editor = useCivitaiArticlesEditor(pendingDraft);
  const isGallery = editor.mode === 'gallery';

  return (
    <section className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
      {/* Header Bar */}
      <div className="px-5 py-3.5 border-b border-zinc-800 bg-zinc-950/60 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-lg bg-indigo-500/15 border border-indigo-500/35 flex items-center justify-center shrink-0">
            <FileText className="w-4 h-4 text-indigo-300" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm font-display font-semibold text-zinc-100">
              Articles{isGallery && editor.articles.length > 0 ? ` (${editor.articles.length})` : ''}
            </h3>
            <p className="text-[11px] text-zinc-400">
              {editor.mode === 'new'
                ? 'Draft or publish a new Civitai article with Couchy gallery images.'
                : editor.mode === 'edit_existing'
                ? 'Editing an existing Civitai article.'
                : 'Browse your Civitai articles and drafts, or compose a new one.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!isGallery && (
            <button
              type="button"
              disabled={editor.isSaving}
              onClick={editor.returnToGallery}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 hover:text-white text-[11px] font-medium whitespace-nowrap cursor-pointer disabled:opacity-50 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>All Articles</span>
            </button>
          )}

          {isGallery && (
            <button
              type="button"
              disabled={editor.isLoadingList}
              onClick={() => void editor.loadArticlesList()}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-300 hover:text-zinc-100 text-[11px] font-medium whitespace-nowrap cursor-pointer disabled:opacity-50 transition-colors"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${editor.isLoadingList ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          )}

          {editor.mode !== 'new' && (
            <button
              type="button"
              disabled={editor.isSaving}
              onClick={editor.openNewArticle}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium whitespace-nowrap cursor-pointer disabled:opacity-50 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Article</span>
            </button>
          )}
        </div>
      </div>

      {/* Body */}
      <div className="p-5 space-y-4">
        {editor.listError && (
          <div className="px-3.5 py-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{editor.listError}</span>
          </div>
        )}

        {isGallery && (
          <CivitaiArticleGalleryGrid
            articles={editor.articles}
            isLoading={editor.isLoadingList}
            onEditArticle={(id) => editor.selectArticleToEdit(id)}
            onNewArticle={editor.openNewArticle}
            onPushToast={onPushToast}
          />
        )}

        {editor.mode === 'edit_existing' && (
          <CivitaiArticleSelectorCard
            articles={editor.articles}
            isLoadingList={editor.isLoadingList}
            isSaving={editor.isSaving}
            selectedArticleId={editor.selectedArticleId}
            loadedArticle={editor.loadedArticle}
            isLoadingDetail={editor.isLoadingDetail}
            detailError={editor.detailError}
            onSelectArticle={editor.selectArticleToEdit}
            onPushToast={onPushToast}
          />
        )}

        {editor.showEditorForm && (
          <CivitaiArticleEditorForm
            mode={editor.mode}
            loadedArticle={editor.loadedArticle}
            isEditingPublished={editor.isEditingPublished}
            title={editor.title}
            onTitleChange={editor.setTitle}
            tagsInput={editor.tagsInput}
            onTagsInputChange={editor.setTagsInput}
            nsfw={editor.nsfw}
            onNsfwChange={editor.setNsfw}
            content={editor.content}
            onContentChange={editor.setContent}
            localCoverImage={editor.localCoverImage}
            existingCoverImage={editor.existingCoverImage}
            onOpenCoverPicker={() => editor.setPickerMode('cover')}
            onClearCoverImage={editor.clearCoverImage}
            onOpenInlinePicker={() => editor.setPickerMode('inline')}
            existingAttachments={editor.existingAttachments}
            preservedCount={editor.preservedCount}
            missingPreservedCount={editor.missingPreservedCount}
            onReloadOriginal={(id) => void editor.loadArticleForEdit(id)}
            isUploadingInline={editor.isUploadingInline}
            inlineUploadError={editor.inlineUploadError}
            insertImageSignal={editor.insertImageSignal}
            isSaving={editor.isSaving}
            saveError={editor.saveError}
            saveResult={editor.saveResult}
            onSubmit={(status) => void editor.handleSubmit(status)}
          />
        )}
      </div>

      {/* Gallery Picker Modal (Cover or Inline Image) */}
      {editor.pickerMode && (
        <CivitaiArticleGalleryPickerModal
          mode={editor.pickerMode}
          characters={characters}
          onSelect={(img) => void editor.handleGalleryImageSelected(img)}
          onClose={() => editor.setPickerMode(null)}
        />
      )}
    </section>
  );
};
