import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../../api/client.ts';
import type { ImageRecord } from '../../../shared/types.ts';
import type { CivitaiAdvisorArticleDraft } from '../../../shared/civitaiAnalyticsBriefTypes.ts';
import type {
  CivitaiArticleAttachment,
  CivitaiArticleCoverImage,
  CivitaiArticleDetail,
  CivitaiArticleSummary,
} from '../../../shared/apiTypes.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';

export type ArticleEditorMode = 'gallery' | 'new' | 'edit_existing';

export interface ArticleSaveResult {
  id: number;
  status: 'Draft' | 'Published';
  url: string;
  editUrl: string;
}

export interface ArticleInsertImageSignal {
  url: string;
  alt?: string;
  nonce: number;
}

export interface PendingArticleDraftPayload {
  draft: CivitaiAdvisorArticleDraft;
  token: number;
}

/**
 * Manages Civitai article list/detail fetching, rich-text composer state,
 * gallery image uploads, preserved Civitai block tracking, and draft/publish saves.
 */
export function useCivitaiArticlesEditor(pendingDraft?: PendingArticleDraftPayload | null) {
  const [mode, setMode] = useState<ArticleEditorMode>('gallery');
  const lastConsumedDraftTokenRef = useRef<number>(0);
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
  const [insertImageSignal, setInsertImageSignal] = useState<ArticleInsertImageSignal | null>(null);

  // Save / Publish submission state
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveResult, setSaveResult] = useState<ArticleSaveResult | null>(null);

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
    } catch (err: unknown) {
      setListError(getErrorMessage(err, 'Failed to load Civitai articles.'));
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
    } catch (err: unknown) {
      setLoadedArticle(null);
      setDetailError(getErrorMessage(err, 'Failed to load article details.'));
    } finally {
      setIsLoadingDetail(false);
    }
  }, []);

  const selectArticleToEdit = useCallback(
    (articleId: number | null) => {
      if (articleId) {
        setMode('edit_existing');
        void loadArticleForEdit(articleId);
      } else {
        setSelectedArticleId(null);
        setLoadedArticle(null);
      }
    },
    [loadArticleForEdit]
  );

  const openNewArticle = useCallback(() => {
    resetFormForNew();
    setMode('new');
  }, [resetFormForNew]);

  // Apply an incoming Advisor-generated draft once per token and switch straight into composer
  useEffect(() => {
    if (!pendingDraft || pendingDraft.token <= lastConsumedDraftTokenRef.current) return;
    lastConsumedDraftTokenRef.current = pendingDraft.token;
    resetFormForNew();
    setTitle(pendingDraft.draft.title);
    setTagsInput(pendingDraft.draft.tags.join(', '));
    setContent(pendingDraft.draft.contentHtml);
    setMode('new');
  }, [pendingDraft, resetFormForNew]);

  const returnToGallery = useCallback(() => {
    setMode('gallery');
    setSaveError(null);
    setSaveResult(null);
    setInlineUploadError(null);
    setDetailError(null);
  }, []);

  const handleModeSwitch = useCallback(
    (nextMode: ArticleEditorMode) => {
      if (nextMode === mode) return;
      setMode(nextMode);
      setSaveError(null);
      setSaveResult(null);
      setInlineUploadError(null);
      if (nextMode === 'new') {
        resetFormForNew();
      } else if (nextMode === 'edit_existing' && selectedArticleId) {
        void loadArticleForEdit(selectedArticleId);
      }
    },
    [mode, resetFormForNew, selectedArticleId, loadArticleForEdit]
  );

  const clearCoverImage = useCallback(() => {
    setLocalCoverImage(null);
    setExistingCoverImage(null);
  }, []);

  const handleGalleryImageSelected = useCallback(
    async (image: ImageRecord) => {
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
        } catch (err: unknown) {
          setInlineUploadError(getErrorMessage(err, 'Failed to upload gallery image to Civitai.'));
        } finally {
          setIsUploadingInline(false);
        }
      }
    },
    [pickerMode]
  );

  const handleSubmit = useCallback(
    async (targetStatus: 'Draft' | 'Published') => {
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

        const nextResult: ArticleSaveResult = {
          id: res.id,
          status: res.status,
          url: res.url,
          editUrl: res.editUrl,
        };
        setSaveResult(nextResult);

        // Refresh list and load the newly saved article in Edit Existing mode
        await loadArticlesList();
        if (mode === 'new') {
          setMode('edit_existing');
        }
        await loadArticleForEdit(res.id);
        setSaveResult(nextResult);
      } catch (err: unknown) {
        setSaveError(getErrorMessage(err, 'Failed to save Civitai article.'));
      } finally {
        setIsSaving(false);
      }
    },
    [
      title,
      content,
      tagsInput,
      mode,
      loadedArticle,
      preservedBlocks,
      existingAttachments,
      existingPublishedAt,
      nsfw,
      localCoverImage,
      existingCoverImage,
      loadArticlesList,
      loadArticleForEdit,
    ]
  );

  const showEditorForm = mode === 'new' || (mode === 'edit_existing' && loadedArticle !== null);
  const isEditingPublished = mode === 'edit_existing' && loadedArticle?.status === 'Published';

  const preservedIds = useMemo(() => Object.keys(preservedBlocks), [preservedBlocks]);
  const missingPreservedCount = useMemo(() => {
    if (preservedIds.length === 0) return 0;
    return preservedIds.filter((id) => !content.includes(`data-block-id="${id}"`)).length;
  }, [preservedIds, content]);

  return {
    mode,
    articles,
    isLoadingList,
    listError,
    selectedArticleId,
    loadedArticle,
    isLoadingDetail,
    detailError,
    title,
    setTitle,
    tagsInput,
    setTagsInput,
    nsfw,
    setNsfw,
    content,
    setContent,
    existingAttachments,
    localCoverImage,
    existingCoverImage,
    pickerMode,
    setPickerMode,
    isUploadingInline,
    inlineUploadError,
    insertImageSignal,
    isSaving,
    saveError,
    saveResult,
    showEditorForm,
    isEditingPublished,
    preservedCount: preservedIds.length,
    missingPreservedCount,
    loadArticlesList,
    loadArticleForEdit,
    selectArticleToEdit,
    openNewArticle,
    returnToGallery,
    handleModeSwitch,
    clearCoverImage,
    handleGalleryImageSelected,
    handleSubmit,
  };
}
