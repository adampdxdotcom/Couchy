import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  Loader2,
  Pencil,
  Plus,
  Save,
  X,
} from 'lucide-react';
import { api } from '../../api/client.ts';
import { invalidateCivitaiScheduleCache } from '../civitai/schedule/useCivitaiScheduleData.ts';
import { useCivitaiRedDomain } from '../civitai/civitaiDomainPref.ts';
import { formatScheduledLabel } from './CivitaiPostScheduleControls.tsx';
import {
  CivitaiEditPostImagesSection,
  type EditablePostPhotoItem,
} from './CivitaiEditPostImagesSection.tsx';
import type { CivitaiCustomSetItem } from './CivitaiCustomSetSelectedTray.tsx';
import type {
  CivitaiPostEditDetailsResponse,
  CivitaiPostEditImage,
  CivitaiPostEditOrderEntry,
  CivitaiPostEditTag,
} from '../../shared/apiTypes.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';

interface CivitaiEditPostModalProps {
  postId: number;
  defaultCharacterId?: number | null;
  onClose: () => void;
  onSaved: () => void;
  onPushToast?: (text: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
}

/**
 * Full-featured modal for editing an existing Civitai Draft, Scheduled, or Published post:
 * edit title/description, add/remove tags, append new local gallery photos, remove remote photos,
 * and reorder all photos (#1 Cover first) without altering the scheduled publish time.
 */
export const CivitaiEditPostModal: React.FC<CivitaiEditPostModalProps> = ({
  postId,
  defaultCharacterId = null,
  onClose,
  onSaved,
  onPushToast,
}) => {
  const { resolveUrl } = useCivitaiRedDomain();
  const [post, setPost] = useState<CivitaiPostEditDetailsResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [title, setTitle] = useState('');
  const [detail, setDetail] = useState('');
  const [keptTags, setKeptTags] = useState<CivitaiPostEditTag[]>([]);
  const [addedTags, setAddedTags] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');

  const [photoItems, setPhotoItems] = useState<EditablePostPhotoItem[]>([]);
  const [removedRemotes, setRemovedRemotes] = useState<CivitaiPostEditImage[]>([]);

  const [isSaving, setIsSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const hydrateFromPost = useCallback((loaded: CivitaiPostEditDetailsResponse) => {
    setPost(loaded);
    setTitle(loaded.title);
    setDetail(loaded.detail);
    setKeptTags(loaded.tags);
    setAddedTags([]);
    setTagInput('');
    setPhotoItems(
      loaded.images.map((img) => ({
        kind: 'remote',
        key: `remote-${img.id}`,
        remote: img,
      }))
    );
    setRemovedRemotes([]);
    setSaveError(null);
  }, []);

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    setLoadError(null);
    api
      .getCivitaiPostEditDetails(postId)
      .then((res) => {
        if (!active) return;
        hydrateFromPost(res);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setLoadError(getErrorMessage(err, `Failed to load Civitai post #${postId}.`));
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [postId, hydrateFromPost]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSaving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isSaving, onClose]);

  const maxImages = post?.maxImages ?? 20;

  // Track exact diffs so Save button accurately reflects pending edits
  const changeSummary = useMemo(() => {
    if (!post) return { hasChanges: false, labels: [] as string[] };
    const labels: string[] = [];
    const titleDirty = title.trim() !== post.title.trim();
    const detailDirty = detail.trim() !== post.detail.trim();
    if (titleDirty || detailDirty) labels.push('Text updated');

    const addedPhotos = photoItems.filter((i) => i.kind === 'local').length;
    if (addedPhotos > 0) labels.push(`+${addedPhotos} photo${addedPhotos === 1 ? '' : 's'}`);
    if (removedRemotes.length > 0) {
      labels.push(`-${removedRemotes.length} photo${removedRemotes.length === 1 ? '' : 's'}`);
    }

    const removedIds = new Set(removedRemotes.map((r) => r.id));
    const defaultRemoteOrder = post.images.filter((i) => !removedIds.has(i.id)).map((i) => i.id);
    const currentOrderKeys = photoItems.map((i) => i.key);
    const defaultKeys = [
      ...defaultRemoteOrder.map((id) => `remote-${id}`),
      ...photoItems.filter((i) => i.kind === 'local').map((i) => i.key),
    ];
    const orderDirty =
      currentOrderKeys.length === defaultKeys.length &&
      currentOrderKeys.some((k, idx) => k !== defaultKeys[idx]);
    if (orderDirty) labels.push('Reordered');

    const removedTagCount = post.tags.length - keptTags.length;
    if (addedTags.length > 0 || removedTagCount > 0) labels.push('Tags updated');

    return { hasChanges: labels.length > 0, labels };
  }, [post, title, detail, photoItems, removedRemotes, keptTags, addedTags]);

  const handleAddTag = () => {
    const clean = tagInput.trim().toLowerCase();
    if (!clean) return;
    const exists =
      keptTags.some((t) => t.name.toLowerCase() === clean) ||
      addedTags.some((t) => t.toLowerCase() === clean);
    if (!exists) {
      setAddedTags((prev) => [...prev, clean]);
    }
    setTagInput('');
  };

  const handleMoveItem = (key: string, direction: -1 | 1) => {
    setPhotoItems((prev) => {
      const idx = prev.findIndex((p) => p.key === key);
      const target = idx + direction;
      if (idx < 0 || target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[idx], next[target]] = [next[target], next[idx]];
      return next;
    });
  };

  const handleRemoveItem = (item: EditablePostPhotoItem) => {
    if (photoItems.length <= 1) return;
    setSaveError(null);
    setPhotoItems((prev) => prev.filter((p) => p.key !== item.key));
    if (item.kind === 'remote') {
      setRemovedRemotes((prev) =>
        prev.some((r) => r.id === item.remote.id) ? prev : [...prev, item.remote]
      );
    }
  };

  const handleRestoreRemote = (remoteId: number) => {
    if (photoItems.length >= maxImages) return;
    const target = removedRemotes.find((r) => r.id === remoteId);
    if (!target) return;
    setRemovedRemotes((prev) => prev.filter((r) => r.id !== remoteId));
    setPhotoItems((prev) => [
      ...prev,
      { kind: 'remote', key: `remote-${target.id}`, remote: target },
    ]);
  };

  const handleToggleLocalAdd = (item: CivitaiCustomSetItem) => {
    setSaveError(null);
    const key = `local-${item.imageId}`;
    setPhotoItems((prev) => {
      if (prev.some((p) => p.key === key)) {
        return prev.filter((p) => p.key !== key);
      }
      if (prev.length >= maxImages) return prev;
      return [...prev, { kind: 'local', key, local: item }];
    });
  };

  const handleAddLocalItems = (items: CivitaiCustomSetItem[]) => {
    setSaveError(null);
    setPhotoItems((prev) => {
      const seen = new Set(prev.map((p) => p.key));
      const next = [...prev];
      for (const item of items) {
        if (next.length >= maxImages) break;
        const key = `local-${item.imageId}`;
        if (!seen.has(key)) {
          seen.add(key);
          next.push({ kind: 'local', key, local: item });
        }
      }
      return next;
    });
  };

  const handleRemoveLocalIds = (localIds: number[]) => {
    const removeKeys = new Set(localIds.map((id) => `local-${id}`));
    setPhotoItems((prev) => prev.filter((p) => !removeKeys.has(p.key)));
  };

  const handleSave = async () => {
    if (!post || isSaving || !changeSummary.hasChanges) return;
    if (photoItems.length < 1) {
      setSaveError('A Civitai post must contain at least 1 photo.');
      return;
    }

    setIsSaving(true);
    setSaveError(null);
    try {
      const keptTagIdSet = new Set(keptTags.map((t) => t.id));
      const removeTagIds = post.tags
        .filter((t) => !keptTagIdSet.has(t.id))
        .map((t) => t.id);

      const addLocalImageIds = photoItems
        .filter((i): i is Extract<EditablePostPhotoItem, { kind: 'local' }> => i.kind === 'local')
        .map((i) => i.local.imageId);

      const finalImageOrder: CivitaiPostEditOrderEntry[] = photoItems.map((item) =>
        item.kind === 'remote'
          ? { kind: 'remote', remoteImageId: item.remote.id }
          : { kind: 'local', localImageId: item.local.imageId }
      );

      const res = await api.updateCivitaiPostEdit(post.postId, {
        title: title.trim(),
        detail: detail.trim(),
        addTags: addedTags,
        removeTagIds,
        removeRemoteImageIds: removedRemotes.map((r) => r.id),
        addLocalImageIds,
        finalImageOrder,
      });

      invalidateCivitaiScheduleCache();
      onSaved();

      if (res.warnings.length > 0) {
        onPushToast?.(
          `Updated Civitai Post #${post.postId} with note: ${res.warnings[0]}`,
          'warning'
        );
      } else {
        onPushToast?.(`Saved changes to Civitai Post #${post.postId}`, 'success');
      }
      onClose();
    } catch (err: unknown) {
      setSaveError(getErrorMessage(err, 'Failed to save changes to Civitai post.'));
    } finally {
      setIsSaving(false);
    }
  };

  const statusTone =
    post?.status === 'published'
      ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
      : post?.status === 'scheduled'
      ? 'bg-violet-500/15 border-violet-500/40 text-violet-300'
      : 'bg-sky-500/15 border-sky-500/40 text-sky-300';

  return (
    <div
      className="fixed inset-0 z-[75] bg-black/80 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={() => {
        if (!isSaving) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="civitai-edit-post-title"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl max-h-[90vh] bg-zinc-900 border border-zinc-800 rounded-xl shadow-2xl flex flex-col overflow-hidden text-xs"
      >
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-zinc-800 flex items-center justify-between gap-3 shrink-0">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h2
              id="civitai-edit-post-title"
              className="text-sm font-display font-semibold text-zinc-100 flex items-center gap-2"
            >
              <Pencil className="w-4 h-4 text-indigo-400 shrink-0" />
              <span className="font-mono tabular-nums">Edit Civitai Post #{postId}</span>
            </h2>
            {post && (
              <span className={`px-2 py-0.5 rounded-md border text-[10px] font-medium ${statusTone}`}>
                {post.status === 'scheduled'
                  ? `Scheduled · ${formatScheduledLabel(post.publishedAt) || ''}`
                  : post.status === 'published'
                  ? 'Published'
                  : 'Draft'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {post && (
              <a
                href={resolveUrl(post.editUrl)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-[11px] text-zinc-300 hover:text-zinc-100 whitespace-nowrap"
              >
                <span>Open on Civitai</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            )}
            <button
              type="button"
              disabled={isSaving}
              onClick={onClose}
              className="p-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-400 hover:text-zinc-100 cursor-pointer disabled:opacity-40"
              aria-label="Close modal"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-4 min-h-0">
          {isLoading ? (
            <div className="py-16 flex items-center justify-center gap-2 text-zinc-400">
              <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
              <span>Loading Civitai post #{postId}…</span>
            </div>
          ) : loadError || !post ? (
            <div className="rounded-lg border border-rose-500/35 bg-rose-950/20 p-4 space-y-2 text-rose-200">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                <span>{loadError || 'Unable to load Civitai post.'}</span>
              </div>
              <a
                href={resolveUrl(`https://civitai.com/posts/${postId}/edit`)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-indigo-300 hover:text-indigo-200 text-[11px]"
              >
                <span>Open Post #{postId} on Civitai</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>
          ) : (
            <>
              <CivitaiEditPostImagesSection
                items={photoItems}
                removedRemotes={removedRemotes}
                maxImages={maxImages}
                defaultCharacterId={defaultCharacterId}
                disabled={isSaving}
                onMoveItem={handleMoveItem}
                onRemoveItem={handleRemoveItem}
                onRestoreRemote={handleRestoreRemote}
                onToggleLocalAdd={handleToggleLocalAdd}
                onAddLocalItems={handleAddLocalItems}
                onRemoveLocalIds={handleRemoveLocalIds}
              />

              {/* Title */}
              <div className="space-y-1">
                <label
                  htmlFor="civitai-edit-post-title-input"
                  className="block text-[11px] font-medium text-zinc-300"
                >
                  Post Title
                </label>
                <input
                  id="civitai-edit-post-title-input"
                  type="text"
                  value={title}
                  disabled={isSaving}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="Optional post title"
                  className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 focus:outline-none focus:border-indigo-500 disabled:opacity-60"
                />
              </div>

              {/* Tags */}
              <div className="space-y-1.5">
                <label
                  htmlFor="civitai-edit-post-tag-input"
                  className="block text-[11px] font-medium text-zinc-300"
                >
                  Post Tags ({keptTags.length + addedTags.length})
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {keptTags.map((t) => (
                    <span
                      key={t.id}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-zinc-950 border border-zinc-800 text-zinc-200 text-[11px]"
                    >
                      <span>{t.name}</span>
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() => setKeptTags((prev) => prev.filter((x) => x.id !== t.id))}
                        className="text-zinc-500 hover:text-rose-400 cursor-pointer"
                        aria-label={`Remove tag ${t.name}`}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                  {addedTags.map((name) => (
                    <span
                      key={`new-${name}`}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-950/70 border border-indigo-500/45 text-indigo-200 text-[11px]"
                    >
                      <span>{name}</span>
                      <button
                        type="button"
                        disabled={isSaving}
                        onClick={() => setAddedTags((prev) => prev.filter((x) => x !== name))}
                        className="text-indigo-300 hover:text-rose-400 cursor-pointer"
                        aria-label={`Remove new tag ${name}`}
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                </div>
                <div className="flex items-center gap-2">
                  <input
                    id="civitai-edit-post-tag-input"
                    type="text"
                    value={tagInput}
                    disabled={isSaving}
                    onChange={(e) => setTagInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddTag();
                      }
                    }}
                    placeholder="Add tag and press Enter..."
                    className="flex-1 px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 focus:outline-none focus:border-indigo-500 disabled:opacity-60"
                  />
                  <button
                    type="button"
                    disabled={isSaving || !tagInput.trim()}
                    onClick={handleAddTag}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-zinc-200 cursor-pointer disabled:opacity-40 whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>Add</span>
                  </button>
                </div>
              </div>

              {/* Description */}
              <div className="space-y-1">
                <label
                  htmlFor="civitai-edit-post-detail"
                  className="block text-[11px] font-medium text-zinc-300"
                >
                  Description
                </label>
                <textarea
                  id="civitai-edit-post-detail"
                  rows={4}
                  value={detail}
                  disabled={isSaving}
                  onChange={(e) => setDetail(e.target.value)}
                  placeholder="Optional post description"
                  className="w-full px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-zinc-100 focus:outline-none focus:border-indigo-500 leading-relaxed disabled:opacity-60"
                />
              </div>

              {saveError && (
                <div className="rounded-lg border border-amber-500/40 bg-amber-950/35 p-3 flex items-start gap-2 text-[11px] text-amber-200">
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                  <span>{saveError}</span>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        {!isLoading && post && (
          <div className="px-5 py-3.5 border-t border-zinc-800 bg-zinc-950/60 flex flex-wrap items-center justify-between gap-3 shrink-0">
            <div className="text-[11px] text-zinc-400 truncate">
              {changeSummary.hasChanges
                ? `Pending: ${changeSummary.labels.join(' · ')}`
                : 'No unsaved changes'}
            </div>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                disabled={isSaving}
                onClick={onClose}
                className="px-4 py-2 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-zinc-300 cursor-pointer disabled:opacity-40 whitespace-nowrap"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSaving || !changeSummary.hasChanges || photoItems.length < 1}
                onClick={() => void handleSave()}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium cursor-pointer disabled:opacity-50 whitespace-nowrap"
              >
                {isSaving ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    <span>Saving to Civitai…</span>
                  </>
                ) : (
                  <>
                    <Save className="w-3.5 h-3.5" />
                    <span>Save Changes</span>
                  </>
                )}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
