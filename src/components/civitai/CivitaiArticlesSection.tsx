import React from 'react';
import { AlertTriangle, FileText, RefreshCw } from 'lucide-react';
import type { CharacterProfile } from '../../shared/types.ts';
import { CivitaiArticleGalleryPickerModal } from './CivitaiArticleGalleryPickerModal.tsx';
import { CivitaiArticleSelectorCard } from './CivitaiArticleSelectorCard.tsx';
import { CivitaiArticleEditorForm } from './CivitaiArticleEditorForm.tsx';
import { useCivitaiArticlesEditor } from './useCivitaiArticlesEditor.ts';

interface CivitaiArticlesSectionProps {
  characters: CharacterProfile[];
}

/**
 * Civitai Articles composer & editor supporting New Article and Edit Existing
 * modes, rich TipTap formatting, inline Couchy gallery image uploads, cover
 * image selection, draft-first publishing, and article engagement stats.
 */
export const CivitaiArticlesSection: React.FC<CivitaiArticlesSectionProps> = ({ characters }) => {
  const editor = useCivitaiArticlesEditor();

  return (
    <section className="bg-zinc-900 border border-zinc-800 rounded-xl overflow-hidden">
      {/* Header Bar */}
      <div className="px-5 py-3.5 border-b border-zinc-800 bg-zinc-950/60 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-indigo-500/15 border border-indigo-500/35 flex items-center justify-center shrink-0">
            <FileText className="w-4 h-4 text-indigo-300" />
          </div>
          <div>
            <h3 className="text-sm font-display font-semibold text-zinc-100">Articles</h3>
            <p className="text-[11px] text-zinc-400">
              Draft or edit Civitai articles with rich formatting and Couchy gallery images.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* New / Edit Existing toggle */}
          <div className="inline-flex rounded-lg bg-zinc-950 border border-zinc-800 p-0.5">
            <button
              type="button"
              onClick={() => editor.handleModeSwitch('new')}
              className={`px-3 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                editor.mode === 'new'
                  ? 'bg-indigo-600/25 text-indigo-200 border border-indigo-500/45'
                  : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
              }`}
            >
              New Article
            </button>
            <button
              type="button"
              onClick={() => editor.handleModeSwitch('edit_existing')}
              className={`px-3 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                editor.mode === 'edit_existing'
                  ? 'bg-indigo-600/25 text-indigo-200 border border-indigo-500/45'
                  : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
              }`}
            >
              Edit Existing{editor.articles.length > 0 ? ` (${editor.articles.length})` : ''}
            </button>
          </div>

          <button
            type="button"
            disabled={editor.isLoadingList}
            onClick={() => void editor.loadArticlesList()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-300 hover:text-zinc-100 text-[11px] font-medium cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${editor.isLoadingList ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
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
