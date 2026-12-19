import React, { useMemo, useState } from 'react';
import {
  Bookmark,
  ExternalLink,
  Eye,
  FileText,
  Heart,
  MessageSquare,
  Pencil,
  Plus,
  Zap,
} from 'lucide-react';
import type { CivitaiArticleSummary } from '../../../shared/apiTypes.ts';
import type { AppToastMessage } from '../../../shared/types.ts';
import { CivitaiAddToShowcaseButton } from '../showcase/CivitaiAddToShowcaseButton.tsx';
import { useCivitaiRedDomain } from '../civitaiDomainPref.ts';

type ArticleStatusFilter = 'all' | 'Published' | 'Draft';

interface CivitaiArticleGalleryGridProps {
  articles: CivitaiArticleSummary[];
  isLoading: boolean;
  onEditArticle: (articleId: number) => void;
  onNewArticle: () => void;
  onPushToast?: (text: string, type?: AppToastMessage['type']) => void;
}

function formatCompactCount(val: number): string {
  if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (val >= 1_000) return `${(val / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  return val.toLocaleString();
}

function formatArticleDate(iso: string | null): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
}

/**
 * Default visual card gallery for the Civitai Articles section.
 * Displays each article's featured cover image, status, date, engagement stats,
 * and quick Edit / View on Civitai actions.
 */
export const CivitaiArticleGalleryGrid: React.FC<CivitaiArticleGalleryGridProps> = ({
  articles,
  isLoading,
  onEditArticle,
  onNewArticle,
  onPushToast,
}) => {
  const { resolveUrl } = useCivitaiRedDomain();
  const [statusFilter, setStatusFilter] = useState<ArticleStatusFilter>('all');
  const [failedCoverIds, setFailedCoverIds] = useState<Record<number, boolean>>({});

  const counts = useMemo(() => {
    let published = 0;
    let drafts = 0;
    for (const art of articles) {
      if (art.status === 'Published') published += 1;
      else drafts += 1;
    }
    return { all: articles.length, published, drafts };
  }, [articles]);

  const filteredArticles = useMemo(() => {
    if (statusFilter === 'all') return articles;
    if (statusFilter === 'Published') return articles.filter((a) => a.status === 'Published');
    return articles.filter((a) => a.status !== 'Published');
  }, [articles, statusFilter]);

  if (isLoading && articles.length === 0) {
    return (
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
        {[0, 1, 2].map((slot) => (
          <div
            key={slot}
            className="rounded-xl bg-zinc-950 border border-zinc-800 overflow-hidden animate-pulse"
          >
            <div className="aspect-[16/10] bg-zinc-900" />
            <div className="p-3.5 space-y-2.5">
              <div className="h-3 w-28 rounded bg-zinc-800" />
              <div className="h-4 w-4/5 rounded bg-zinc-800" />
              <div className="h-3 w-full rounded bg-zinc-900" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (articles.length === 0) {
    return (
      <div className="rounded-xl bg-zinc-950 border border-zinc-800 px-6 py-10 text-center space-y-3">
        <div className="w-10 h-10 mx-auto rounded-lg bg-zinc-900 border border-zinc-800 flex items-center justify-center text-zinc-400">
          <FileText className="w-5 h-5" />
        </div>
        <div className="space-y-1">
          <p className="text-sm font-medium text-zinc-200">No Civitai articles yet</p>
          <p className="text-xs text-zinc-400 max-w-md mx-auto">
            Draft or publish articles using rich formatting and images from your Couchy gallery.
          </p>
        </div>
        <button
          type="button"
          onClick={onNewArticle}
          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium cursor-pointer transition-colors"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>New Article</span>
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Status Filter Bar (only when both Drafts and Published articles exist) */}
      {counts.published > 0 && counts.drafts > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-lg bg-zinc-950 border border-zinc-800 p-0.5 gap-0.5">
            {(
              [
                { id: 'all', label: `All (${counts.all})` },
                { id: 'Published', label: `Published (${counts.published})` },
                { id: 'Draft', label: `Drafts (${counts.drafts})` },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id)}
                className={`px-3 py-1 rounded-md text-[11px] font-medium whitespace-nowrap transition-colors cursor-pointer ${
                  statusFilter === tab.id
                    ? 'bg-zinc-800 text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
          <span className="text-[11px] text-zinc-500">
            To delete an article, open it on Civitai.
          </span>
        </div>
      )}

      {/* Article Cards Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
        {filteredArticles.map((art) => {
          const isPublished = art.status === 'Published';
          const dateLabel = formatArticleDate(art.publishedAt || art.updatedAt);
          const hasValidCover = Boolean(art.coverImageUrl && !failedCoverIds[art.id]);

          return (
            <article
              key={art.id}
              className="group bg-zinc-950 border border-zinc-800 hover:border-zinc-700 rounded-xl overflow-hidden flex flex-col transition-colors"
            >
              {/* Featured Cover Image (clicks through to Edit) */}
              <button
                type="button"
                onClick={() => onEditArticle(art.id)}
                className="relative aspect-[16/10] w-full bg-zinc-900 overflow-hidden text-left cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
                aria-label={`Edit article ${art.title}`}
              >
                {hasValidCover ? (
                  <img
                    src={art.coverImageUrl!}
                    alt={art.title}
                    loading="lazy"
                    decoding="async"
                    referrerPolicy="no-referrer"
                    onError={() =>
                      setFailedCoverIds((prev) => ({ ...prev, [art.id]: true }))
                    }
                    className="w-full h-full object-cover transition-transform duration-200 group-hover:scale-[1.02]"
                  />
                ) : (
                  <div className="w-full h-full bg-gradient-to-br from-zinc-900 via-zinc-950 to-zinc-900 flex flex-col items-center justify-center gap-1.5 text-zinc-500 px-4 text-center">
                    <FileText className="w-6 h-6 text-zinc-600" />
                    <span className="text-[11px]">No featured image</span>
                  </div>
                )}
              </button>

              {/* Card Body */}
              <div className="p-3.5 flex-1 flex flex-col justify-between gap-3">
                <div className="space-y-1.5 min-w-0">
                  {/* Quiet Unboxed Metadata Line */}
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-500 font-mono tabular-nums">
                    <span
                      className={`font-sans font-medium ${
                        isPublished
                          ? 'text-emerald-400'
                          : art.status === 'Draft'
                          ? 'text-amber-400'
                          : 'text-zinc-400'
                      }`}
                    >
                      {art.status}
                    </span>
                    {dateLabel && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="font-sans text-zinc-400">{dateLabel}</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span>#{art.id}</span>
                  </div>

                  {/* Article Title */}
                  <button
                    type="button"
                    onClick={() => onEditArticle(art.id)}
                    className="block w-full text-left text-sm font-semibold text-zinc-100 hover:text-indigo-300 transition-colors line-clamp-2 leading-snug cursor-pointer"
                    title={art.title}
                  >
                    {art.title}
                  </button>
                </div>

                {/* Engagement Stats & Card Actions */}
                <div className="space-y-2.5 pt-2.5 border-t border-zinc-800/80">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono tabular-nums text-zinc-300">
                    <span className="inline-flex items-center gap-1" title="Views">
                      <Eye className="w-3.5 h-3.5 text-zinc-500" />
                      {formatCompactCount(art.stats.viewCount)}
                    </span>
                    <span className="inline-flex items-center gap-1" title="Reactions">
                      <Heart className="w-3.5 h-3.5 text-rose-400/80" />
                      {formatCompactCount(art.stats.reactionCount)}
                    </span>
                    <span className="inline-flex items-center gap-1" title="Comments">
                      <MessageSquare className="w-3.5 h-3.5 text-sky-400/80" />
                      {formatCompactCount(art.stats.commentCount)}
                    </span>
                    <span className="inline-flex items-center gap-1" title="Saves / Collections">
                      <Bookmark className="w-3.5 h-3.5 text-indigo-400/80" />
                      {formatCompactCount(art.stats.collectedCount)}
                    </span>
                    {art.stats.tippedAmountCount > 0 && (
                      <span className="inline-flex items-center gap-1" title="Buzz Tipped">
                        <Zap className="w-3.5 h-3.5 text-amber-400/80" />
                        {formatCompactCount(art.stats.tippedAmountCount)}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onEditArticle(art.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-900 hover:bg-indigo-600 border border-zinc-800 hover:border-indigo-500 text-zinc-200 hover:text-white text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors"
                      >
                        <Pencil className="w-3 h-3" />
                        <span>Edit</span>
                      </button>

                      {art.status === 'Published' && (
                        <CivitaiAddToShowcaseButton
                          entityType="Article"
                          entityId={art.id}
                          size="compact"
                          onPushToast={onPushToast}
                        />
                      )}
                    </div>

                    <div className="flex items-center gap-2 text-[11px]">
                      <a
                        href={resolveUrl(art.url)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-zinc-400 hover:text-zinc-100 whitespace-nowrap transition-colors"
                        title="View article on Civitai"
                      >
                        <span>View</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                      <span aria-hidden="true" className="text-zinc-700">
                        ·
                      </span>
                      <a
                        href={resolveUrl(art.editUrl)}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-indigo-400 hover:text-indigo-300 whitespace-nowrap transition-colors"
                        title="Open in Civitai web editor"
                      >
                        <span>Civitai</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    </div>
                  </div>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
};
