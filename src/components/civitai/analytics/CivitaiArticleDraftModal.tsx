import React, { useEffect, useState } from 'react';
import { AlertTriangle, BarChart3, FileText, Loader2, Sparkles, X } from 'lucide-react';
import { api } from '../../../api/client.ts';
import type { CivitaiAdvisorChartSpec } from '../../../shared/civitaiAdvisorChartTypes.ts';
import type {
  CivitaiAdvisorArticleDraft,
  CivitaiAdvisorArticleTone,
  CivitaiAdvisorChatTurn,
} from '../../../shared/civitaiAnalyticsBriefTypes.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';
import {
  embedUploadedChartsIntoArticleHtml,
  renderAdvisorChartToPngBase64,
} from './civitaiAdvisorChartSvg.ts';

interface CivitaiArticleDraftModalProps {
  targetTurn: CivitaiAdvisorChatTurn | null;
  turnsIncludedCount: number;
  eligibleCharts: CivitaiAdvisorChartSpec[];
  onClose: () => void;
  onDraftReady: (draft: CivitaiAdvisorArticleDraft) => void;
}

const TONE_OPTIONS: ReadonlyArray<{
  value: CivitaiAdvisorArticleTone;
  label: string;
  desc: string;
}> = [
  {
    value: 'musing',
    label: 'Musing',
    desc: 'Conversational creator reflection on what landed & surprised you',
  },
  {
    value: 'breakdown',
    label: 'Breakdown',
    desc: 'Practical takeaways, stats, settings & lessons learned',
  },
  {
    value: 'recap',
    label: 'Recap',
    desc: 'Casual creator journal update on recent momentum & next steps',
  },
];

/**
 * Compact modal launched from an Advisor chat reply to configure tone, chart inclusion,
 * and an optional note before drafting a Civitai article and uploading chart PNGs.
 */
export const CivitaiArticleDraftModal: React.FC<CivitaiArticleDraftModalProps> = ({
  targetTurn,
  turnsIncludedCount,
  eligibleCharts,
  onClose,
  onDraftReady,
}) => {
  const [tone, setTone] = useState<CivitaiAdvisorArticleTone>('musing');
  const [angleNote, setAngleNote] = useState('');
  const [selectedChartIds, setSelectedChartIds] = useState<string[]>([]);
  const [allowNewCharts, setAllowNewCharts] = useState(true);
  const [isDrafting, setIsDrafting] = useState(false);
  const [statusLabel, setStatusLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!targetTurn) return;
    setError(null);
    setAngleNote('');
    setStatusLabel(null);
    setSelectedChartIds(eligibleCharts.map((c) => c.id));
    setAllowNewCharts(true);
  }, [targetTurn?.id]);

  useEffect(() => {
    if (!targetTurn || isDrafting) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [targetTurn, isDrafting, onClose]);

  if (!targetTurn) return null;

  const toggleChartId = (id: string) => {
    setSelectedChartIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isDrafting) return;
    setIsDrafting(true);
    setError(null);
    setStatusLabel('Drafting with Local LLM…');

    try {
      const res = await api.draftCivitaiArticleFromChat({
        turnId: targetTurn.id,
        tone,
        angleNote: angleNote.trim() || null,
        includeChartIds: selectedChartIds,
        allowNewCharts,
      });

      const draft = res.draft;
      const chartsToUpload = Array.isArray(draft.charts) ? draft.charts : [];
      const uploadedCharts: Array<{ chart: CivitaiAdvisorChartSpec; url: string }> = [];

      // Render each chart to a 2x PNG and upload to Civitai CDN; never block draft opening on single upload error
      for (let i = 0; i < chartsToUpload.length; i++) {
        const chart = chartsToUpload[i];
        setStatusLabel(`Uploading chart ${i + 1} of ${chartsToUpload.length} to Civitai…`);
        try {
          const pngDataUrl = await renderAdvisorChartToPngBase64(chart);
          const uploaded = await api.uploadCivitaiArticleChartPng(pngDataUrl);
          if (uploaded?.url) {
            uploadedCharts.push({ chart, url: uploaded.url });
          }
        } catch {
          // Non-fatal: keep drafting even if Civitai CDN upload fails or key is missing
        }
      }

      const finalHtml = embedUploadedChartsIntoArticleHtml(draft.contentHtml, uploadedCharts);
      onDraftReady({ ...draft, contentHtml: finalHtml });
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Failed to draft article from Advisor chat.'));
    } finally {
      setIsDrafting(false);
      setStatusLabel(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
      onClick={() => {
        if (!isDrafting) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="civitai-article-draft-modal-title"
    >
      <form
        onSubmit={handleGenerate}
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl border border-zinc-800 bg-zinc-950 shadow-2xl overflow-hidden"
      >
        {/* Header */}
        <div className="px-4 py-3 border-b border-zinc-800/80 bg-zinc-900/50 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <FileText className="w-4 h-4 text-indigo-400 shrink-0" />
            <div className="min-w-0">
              <h3
                id="civitai-article-draft-modal-title"
                className="text-sm font-semibold text-zinc-100 truncate"
              >
                Turn into Article Draft
              </h3>
              <p className="text-[11px] text-zinc-400 truncate">
                Opens in the Articles editor as an unpublished draft
              </p>
            </div>
          </div>

          <button
            type="button"
            disabled={isDrafting}
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 rounded-lg text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800/80 transition-colors cursor-pointer disabled:opacity-40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 space-y-4">
          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          {/* Style / Tone Selector */}
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-zinc-200">Article Style</label>
            <div className="grid grid-cols-3 gap-2">
              {TONE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  disabled={isDrafting}
                  onClick={() => setTone(opt.value)}
                  className={`p-2.5 rounded-xl border text-left transition-colors cursor-pointer disabled:opacity-50 ${
                    tone === opt.value
                      ? 'border-indigo-500/70 bg-indigo-500/15 text-indigo-100'
                      : 'border-zinc-800 bg-zinc-900/60 text-zinc-300 hover:border-zinc-700'
                  }`}
                >
                  <div className="text-xs font-semibold">{opt.label}</div>
                  <div className="mt-0.5 text-[10px] text-zinc-400 leading-snug">{opt.desc}</div>
                </button>
              ))}
            </div>
          </div>

          {/* Chart Inclusion Controls */}
          <div className="space-y-2 rounded-xl border border-zinc-800/80 bg-zinc-900/40 p-3">
            <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
              <BarChart3 className="w-3.5 h-3.5 text-indigo-400" />
              <span>Charts</span>
            </div>

            {eligibleCharts.length > 0 && (
              <div className="space-y-1.5">
                {eligibleCharts.map((c) => (
                  <label
                    key={c.id}
                    className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      disabled={isDrafting}
                      checked={selectedChartIds.includes(c.id)}
                      onChange={() => toggleChartId(c.id)}
                      className="rounded border-zinc-700 bg-zinc-900 text-indigo-500 focus:ring-indigo-500/40"
                    />
                    <span className="truncate">
                      {c.title}
                      {c.subtitle && (
                        <span className="ml-1 text-[10px] text-zinc-500">({c.subtitle})</span>
                      )}
                    </span>
                  </label>
                ))}
              </div>
            )}

            <label className="flex items-center gap-2 text-xs text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                disabled={isDrafting}
                checked={allowNewCharts}
                onChange={(e) => setAllowNewCharts(e.target.checked)}
                className="rounded border-zinc-700 bg-zinc-900 text-indigo-500 focus:ring-indigo-500/40"
              />
              <span>Allow Advisor to generate new charts if helpful</span>
            </label>
          </div>

          {/* Optional Creator Note */}
          <div className="space-y-1.5">
            <label htmlFor="advisor-article-angle" className="block text-xs font-medium text-zinc-200">
              Your angle or note <span className="text-zinc-500 font-normal">(optional)</span>
            </label>
            <textarea
              id="advisor-article-angle"
              rows={2}
              maxLength={400}
              disabled={isDrafting}
              value={angleNote}
              onChange={(e) => setAngleNote(e.target.value)}
              placeholder="e.g. Mention I was surprised the nighttime shots beat portraits, and I'm trying lower CFG next..."
              className="w-full rounded-lg bg-zinc-900 border border-zinc-800 focus:border-indigo-500 px-3 py-2 text-xs text-zinc-100 placeholder:text-zinc-500 focus:outline-none resize-none disabled:opacity-50"
            />
          </div>

          {/* Context Budget Note */}
          <div className="rounded-lg border border-zinc-800/80 bg-zinc-900/40 px-3 py-2 text-[11px] text-zinc-400 leading-relaxed">
            Uses <span className="text-zinc-200 font-mono">{turnsIncludedCount}</span> chat{' '}
            {turnsIncludedCount === 1 ? 'turn' : 'turns'} up to this reply (capped at 16 recent turns /
            ~14k chars to fit local LLM context) with a 4-minute generation timeout.
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t border-zinc-800/80 bg-zinc-900/40 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={isDrafting}
            onClick={onClose}
            className="px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-xs font-medium text-zinc-300 cursor-pointer disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isDrafting}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white transition-colors cursor-pointer disabled:opacity-60"
          >
            {isDrafting ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>{statusLabel || 'Drafting with Local LLM…'}</span>
              </>
            ) : (
              <>
                <Sparkles className="w-3.5 h-3.5" />
                <span>Draft Article</span>
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
};
