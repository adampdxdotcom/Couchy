import React from 'react';
import {
  AlertTriangle,
  Bookmark,
  ExternalLink,
  Eye,
  Heart,
  Loader2,
  MessageSquare,
  Zap,
} from 'lucide-react';
import type { CivitaiArticleDetail, CivitaiArticleSummary } from '../../../shared/apiTypes.ts';
import type { AppToastMessage } from '../../../shared/types.ts';
import { CivitaiAddToShowcaseButton } from '../showcase/CivitaiAddToShowcaseButton.tsx';
import { useCivitaiRedDomain } from '../civitaiDomainPref.ts';

interface CivitaiArticleSelectorCardProps {
  articles: CivitaiArticleSummary[];
  isLoadingList: boolean;
  isSaving: boolean;
  selectedArticleId: number | null;
  loadedArticle: CivitaiArticleDetail | null;
  isLoadingDetail: boolean;
  detailError: string | null;
  onSelectArticle: (articleId: number | null) => void;
  onPushToast?: (text: string, type?: AppToastMessage['type']) => void;
}

function formatCompact(val: number): string {
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return val.toLocaleString();
}

/**
 * Dropdown selector for choosing an existing Civitai draft/published article to edit,
 * paired with engagement stats and direct View / Edit on Civitai links.
 */
export const CivitaiArticleSelectorCard: React.FC<CivitaiArticleSelectorCardProps> = ({
  articles,
  isLoadingList,
  isSaving,
  selectedArticleId,
  loadedArticle,
  isLoadingDetail,
  detailError,
  onSelectArticle,
  onPushToast,
}) => {
  const { resolveUrl } = useCivitaiRedDomain();
  return (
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
          onSelectArticle(nextId);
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
            {loadedArticle.status === 'Published' && (
              <CivitaiAddToShowcaseButton
                entityType="Article"
                entityId={loadedArticle.id}
                size="compact"
                onPushToast={onPushToast}
              />
            )}
            <a
              href={resolveUrl(loadedArticle.url)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-zinc-300 hover:text-zinc-100 text-[11px]"
            >
              <span>View</span>
              <ExternalLink className="w-3 h-3" />
            </a>
            <a
              href={resolveUrl(loadedArticle.editUrl)}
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
  );
};
