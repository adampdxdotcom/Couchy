import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Bookmark,
  CheckCircle2,
  ExternalLink,
  Eye,
  FileText,
  Heart,
  Image as ImageIcon,
  Loader2,
  Lock,
  MessageSquare,
  Paperclip,
  RefreshCw,
  RotateCcw,
  Send,
  Save,
  X,
  Zap,
} from 'lucide-react';
import { api } from '../../api/client.ts';
import type { CharacterProfile, ImageRecord } from '../../shared/types.ts';
import type {
  CivitaiArticleAttachment,
  CivitaiArticleCoverImage,
  CivitaiArticleDetail,
  CivitaiArticleSummary,
} from '../../shared/apiTypes.ts';
import { CivitaiRichTextEditor } from './CivitaiRichTextEditor.tsx';
import { CivitaiArticleGalleryPickerModal } from './CivitaiArticleGalleryPickerModal.tsx';

type ArticleEditorMode = 'new' | 'edit_existing';

interface CivitaiArticlesSectionProps {
  characters: CharacterProfile[];
}

function formatCompact(val: number): string {
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return val.toLocaleString();
}

/**
 * Civitai Articles composer & editor supporting New Article and Edit Existing
 * modes, rich TipTap formatting, inline Couchy gallery image uploads, cover
 * image selection, draft-first publishing, and article engagement stats.
 */
export const CivitaiArticlesSection: React.FC<CivitaiArticlesSectionProps> = ({ characters }) => {
  const [mode, setMode] = useState<ArticleEditorMode>('new');
  const [articles, setArticles] = useState<CivitaiArticleSummary[]>([]);
  const [isLoadingList, setIsLoadingList] = useState<boolean>(true);
  const [listError, setListError] = useState<string | null>(null);

  // Edit Existing target state
  const [selectedArticleId, setSelectedArticleId] = useState<number | null>(null);
  const [loadedArticle, setLoadedArticle] = useState<CivitaiArticleDetail | null>(null);
  const [isLoadingDetail, setIsLoadingDetail] = useState<boolean>(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  // Form fields
  const [title, setTitle] = useState<string>('');
  const [tagsInput, setTagsInput] = useState<string>('');
  const [nsfw, setNsfw] = useState<boolean>(false);
  const [content, setContent] = useState<string>('');
  const [preservedBlocks, setPreservedBlocks] = useState<Record<string, string>>({});
  const [existingAttachments, setExistingAttachments] = useState<CivitaiArticleAttachment[]>([]);
  const [existingPublishedAt, setExistingPublishedAt] = useState<string | null>(null);
  const [localCoverImage, setLocalCoverImage] = useState<ImageRecord | null>(null);
  const [existingCoverImage, setExistingCoverImage] = useState<CivitaiArticleCoverImage | null>(null);

  // Gallery picker & inline image upload state
  const [pickerMode, setPickerMode] = useState<'cover' | 'inline' | null>(null);
  const [isUploadingInline, setIsUploadingInline] = useState<boolean>(false);
  const [inlineUploadError, setInlineUploadError] = useState<string | null>(null);
  const [insertImageSignal, setInsertImageSignal] = useState<{
    url: string;
    alt?: string;
    nonce: number;
  } | null>(null);

  // Save / Publish submission state
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveResult, setSaveResult] = useState<{
    id: number;
    status: 'Draft' | 'Published';
    url: string;
    editUrl: string;
  } | null>(null);

  const resetFormForNew = useCallback(() => {
    setSelectedArticleId(null);
    setLoadedArticle(null);
    setDetailError(null);
    setTitle('');
    setTagsInput('');
    setNsfw(false);
    setContent('');
    setPreservedBlocks({});
    setExistingAttachments([]);
    setExistingPublishedAt(null);
    setLocalCoverImage(null);
    setExistingCoverImage(null);
    setInlineUploadError(null);
    setSaveError(null);
    setSaveResult(null);
  }, []);

  const loadArticlesList = useCallback(async () => {
    setIsLoadingList(true);
    setListError(null);
    try {
      const res = await api.listCivitaiArticles();
      setArticles(res.items);
    } catch (err: any) {
      setListError(err?.message || 'Failed to load Civitai articles.');
    } finally {
      setIsLoadingList(false);
    }
  }, []);

  useEffect(() => {
    void loadArticlesList();
  }, [loadArticlesList]);

  const loadArticleForEdit = useCallback(async (articleId: number) => {
    setSelectedArticleId(articleId);
    setIsLoadingDetail(true);
    setDetailError(null);
    setSaveError(null);
    setSaveResult(null);
    setInlineUploadError(null);
    try {
      const res = await api.getCivitaiArticleDetail(articleId);
      const art = res.article;
      setLoadedArticle(art);
      setTitle(art.title);
      setTagsInput(art.tags.join(', '));
      setNsfw(art.nsfw);
      setContent(art.content);
      setPreservedBlocks(art.preservedBlocks || {});
      setExistingAttachments(art.attachments || []);
      setExistingPublishedAt(art.publishedAt || null);
      setLocalCoverImage(null);
      setExistingCoverImage(art.coverImage);
    } catch (err: any) {
      setLoadedArticle(null);
      setDetailError(err?.message || 'Failed to load article details.');
    } finally {
      setIsLoadingDetail(false);
    }
  }, []);

  const handleModeSwitch = (nextMode: ArticleEditorMode) => {
    if (nextMode === mode) return;
    setMode(nextMode);
    setSaveError(null);
    setSaveResult(null);
    setInlineUploadError(null);
    if (nextMode === 'new') {
      resetFormForNew();
    } else if (selectedArticleId) {
      void loadArticleForEdit(selectedArticleId);
    }
  };

  const handleGalleryImageSelected = async (image: ImageRecord) => {
    const activePicker = pickerMode;
    setPickerMode(null);
    if (activePicker === 'cover') {
      setLocalCoverImage(image);
      setExistingCoverImage(null);
      return;
    }
    if (activePicker === 'inline') {
      setIsUploadingInline(true);
      setInlineUploadError(null);
      try {
        const uploaded = await api.uploadCivitaiArticleImage(image.id);
        setInsertImageSignal({
          url: uploaded.url,
          alt: image.filename,
          nonce: Date.now(),
        });
      } catch (err: any) {
        setInlineUploadError(err?.message || 'Failed to upload gallery image to Civitai.');
      } finally {
        setIsUploadingInline(false);
      }
    }
  };

  const handleSubmit = async (targetStatus: 'Draft' | 'Published') => {
    if (!title.trim()) {
      setSaveError('Please enter an article title.');
      return;
    }
    if (!content.trim()) {
      setSaveError('Please write some article content before saving.');
      return;
    }

    setIsSaving(true);
    setSaveError(null);
    setSaveResult(null);
    try {
      const tags = tagsInput
        .split(',')
        .map((t) => t.trim())
        .filter(Boolean);

      const res = await api.upsertCivitaiArticle({
        id: mode === 'edit_existing' && loadedArticle ? loadedArticle.id : null,
        title: title.trim(),
        content,
        preservedBlocks,
        attachments: existingAttachments,
        publishedAt: existingPublishedAt,
        tags,
        nsfw,
        coverImageId: localCoverImage ? localCoverImage.id : null,
        existingCoverImage: localCoverImage ? null : existingCoverImage,
        status: targetStatus,
      });

      setSaveResult({
        id: res.id,
        status: res.status,
        url: res.url,
        editUrl: res.editUrl,
      });

      // Refresh article list and switch into Edit Existing for the newly saved article
      await loadArticlesList();
      if (mode === 'new') {
        setMode('edit_existing');
      }
      await loadArticleForEdit(res.id);
      setSaveResult({
        id: res.id,
        status: res.status,
        url: res.url,
        editUrl: res.editUrl,
      });
    } catch (err: any) {
      setSaveError(err?.message || 'Failed to save Civitai article.');
    } finally {
      setIsSaving(false);
    }
  };

  const showEditorForm = mode === 'new' || (mode === 'edit_existing' && loadedArticle !== null);
  const isEditingPublished = mode === 'edit_existing' && loadedArticle?.status === 'Published';

  const preservedIds = useMemo(() => Object.keys(preservedBlocks), [preservedBlocks]);
  const missingPreservedCount = useMemo(() => {
    if (preservedIds.length === 0) return 0;
    return preservedIds.filter((id) => !content.includes(`data-block-id="${id}"`)).length;
  }, [preservedIds, content]);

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
              onClick={() => handleModeSwitch('new')}
              className={`px-3 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                mode === 'new'
                  ? 'bg-indigo-600/25 text-indigo-200 border border-indigo-500/45'
                  : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
              }`}
            >
              New Article
            </button>
            <button
              type="button"
              onClick={() => handleModeSwitch('edit_existing')}
              className={`px-3 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                mode === 'edit_existing'
                  ? 'bg-indigo-600/25 text-indigo-200 border border-indigo-500/45'
                  : 'text-zinc-400 hover:text-zinc-200 border border-transparent'
              }`}
            >
              Edit Existing{articles.length > 0 ? ` (${articles.length})` : ''}
            </button>
          </div>

          <button
            type="button"
            disabled={isLoadingList}
            onClick={() => void loadArticlesList()}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-300 hover:text-zinc-100 text-[11px] font-medium cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoadingList ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="p-5 space-y-4">
        {listError && (
          <div className="px-3.5 py-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-200 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{listError}</span>
          </div>
        )}

        {/* Edit Existing Article Selector & Stats Strip */}
        {mode === 'edit_existing' && (
          <div className="p-3.5 rounded-xl bg-zinc-950 border border-zinc-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-[11px] font-medium text-zinc-300">
                Select Civitai Article to Edit
              </label>
              <span className="text-[11px] text-zinc-500">
                To delete an article, open it on Civitai.
              </span>
            </div>

            <select
              disabled={isLoadingList || isSaving}
              value={selectedArticleId ? String(selectedArticleId) : ''}
              onChange={(e) => {
                const nextId = e.target.value ? Number(e.target.value) : null;
                if (nextId) {
                  void loadArticleForEdit(nextId);
                } else {
                  setSelectedArticleId(null);
                  setLoadedArticle(null);
                }
              }}
              className="w-full px-3 py-2 rounded-lg bg-zinc-900 border border-zinc-800 focus:border-indigo-500 focus:outline-none text-xs text-zinc-100"
            >
              <option value="">
                {isLoadingList
                  ? 'Loading your Civitai articles…'
                  : articles.length === 0
                  ? 'No Civitai articles or drafts found yet'
                  : 'Choose a draft or published article…'}
              </option>
              {articles.map((art) => (
                <option key={art.id} value={String(art.id)}>
                  [{art.status}] {art.title} (#{art.id})
                </option>
              ))}
            </select>

            {isLoadingDetail && (
              <div className="flex items-center gap-2 py-2 text-zinc-400">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                <span>Loading article content…</span>
              </div>
            )}

            {detailError && (
              <div className="px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-200 flex items-center gap-2">
                <AlertTriangle className="w-3.5 h-3.5 text-rose-400 shrink-0" />
                <span>{detailError}</span>
              </div>
            )}

            {/* Loaded Article Stats & External Civitai Links */}
            {loadedArticle && !isLoadingDetail && (
              <div className="pt-2.5 border-t border-zinc-800/80 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3 text-[11px]">
                  <span
                    className={`px-2 py-0.5 rounded font-medium border ${
                      loadedArticle.status === 'Published'
                        ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
                        : 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                    }`}
                  >
                    {loadedArticle.status}
                  </span>
                  <span className="inline-flex items-center gap-1 text-zinc-300 font-mono tabular-nums" title="Views">
                    <Eye className="w-3.5 h-3.5 text-zinc-500" />
                    {formatCompact(loadedArticle.stats.viewCount)}
                  </span>
                  <span className="inline-flex items-center gap-1 text-zinc-300 font-mono tabular-nums" title="Reactions">
                    <Heart className="w-3.5 h-3.5 text-rose-400/80" />
                    {formatCompact(loadedArticle.stats.reactionCount)}
                  </span>
                  <span className="inline-flex items-center gap-1 text-zinc-300 font-mono tabular-nums" title="Comments">
                    <MessageSquare className="w-3.5 h-3.5 text-sky-400/80" />
                    {formatCompact(loadedArticle.stats.commentCount)}
                  </span>
                  <span className="inline-flex items-center gap-1 text-zinc-300 font-mono tabular-nums" title="Saves / Collections">
                    <Bookmark className="w-3.5 h-3.5 text-indigo-400/80" />
                    {formatCompact(loadedArticle.stats.collectedCount)}
                  </span>
                  <span className="inline-flex items-center gap-1 text-zinc-300 font-mono tabular-nums" title="Buzz Tipped">
                    <Zap className="w-3.5 h-3.5 text-amber-400/80" />
                    {formatCompact(loadedArticle.stats.tippedAmountCount)}
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <a
                    href={loadedArticle.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-zinc-300 hover:text-zinc-100 text-[11px]"
                  >
                    <span>View</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                  <a
                    href={loadedArticle.editUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-indigo-300 hover:text-indigo-200 text-[11px]"
                  >
                    <span>Edit on Civitai</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Unified Article Editor Form */}
        {showEditorForm && (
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
                  onChange={(e) => setTitle(e.target.value)}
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
                  onChange={(e) => setTagsInput(e.target.value)}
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
                    onChange={(e) => setNsfw(e.target.checked)}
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
                  onClick={() => setPickerMode('cover')}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-700 hover:border-indigo-500/60 text-zinc-200 text-[11px] font-medium cursor-pointer disabled:opacity-50"
                >
                  <ImageIcon className="w-3.5 h-3.5 text-indigo-300" />
                  <span>{localCoverImage || existingCoverImage ? 'Change Cover' : 'Choose from Gallery'}</span>
                </button>
                {(localCoverImage || existingCoverImage) && (
                  <button
                    type="button"
                    disabled={isSaving}
                    onClick={() => {
                      setLocalCoverImage(null);
                      setExistingCoverImage(null);
                    }}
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

              {preservedIds.length > 0 && missingPreservedCount === 0 && (
                <div className="px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-[11px] text-zinc-300 flex items-center gap-2">
                  <Lock className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
                  <span>
                    Preserving{' '}
                    <strong className="font-mono tabular-nums text-zinc-100">
                      {preservedIds.length}
                    </strong>{' '}
                    Civitai media/widget {preservedIds.length === 1 ? 'block' : 'blocks'} — editing text keeps them intact on save.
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
                      onClick={() => void loadArticleForEdit(loadedArticle.id)}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded bg-zinc-900 border border-amber-500/40 text-amber-200 hover:text-amber-100 cursor-pointer whitespace-nowrap shrink-0"
                    >
                      <RotateCcw className="w-3 h-3" />
                      <span>Reload Original</span>
                    </button>
                  )}
                </div>
              )}

              <CivitaiRichTextEditor
                value={content}
                disabled={isSaving}
                onChange={setContent}
                placeholder="Write your article using headings, lists, links, code blocks, and inline gallery images…"
                onRequestInsertImage={() => setPickerMode('inline')}
                isUploadingImage={isUploadingInline}
                insertImageSignal={insertImageSignal}
                editorClassName="civitai-rich-editor-tall"
              />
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
                    href={saveResult.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-950/70 border border-emerald-500/30 hover:border-emerald-400/60 text-emerald-200 text-[11px]"
                  >
                    <span>Open Article</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                  <a
                    href={saveResult.editUrl}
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
                      onClick={() => void handleSubmit('Draft')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-zinc-950 border border-zinc-700 hover:border-zinc-600 text-zinc-200 font-medium cursor-pointer disabled:opacity-50"
                    >
                      <Save className="w-3.5 h-3.5" />
                      <span>Save as Draft</span>
                    </button>
                    <button
                      type="button"
                      disabled={isSaving || isUploadingInline}
                      onClick={() => void handleSubmit('Published')}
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
                      onClick={() => void handleSubmit('Published')}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-zinc-950 border border-zinc-700 hover:border-indigo-500/60 text-zinc-200 hover:text-indigo-200 font-medium cursor-pointer disabled:opacity-50"
                    >
                      <Send className="w-3.5 h-3.5" />
                      <span>Publish on Civitai</span>
                    </button>
                    <button
                      type="button"
                      disabled={isSaving || isUploadingInline}
                      onClick={() => void handleSubmit('Draft')}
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
        )}
      </div>

      {/* Gallery Picker Modal (Cover or Inline Image) */}
      {pickerMode && (
        <CivitaiArticleGalleryPickerModal
          mode={pickerMode}
          characters={characters}
          onSelect={(img) => void handleGalleryImageSelected(img)}
          onClose={() => setPickerMode(null)}
        />
      )}
    </section>
  );
};
