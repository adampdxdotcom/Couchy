import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  History,
  Loader2,
  MessageSquare,
  Send,
  Sparkles,
  Trash2,
} from 'lucide-react';
import { api } from '../../api/client.ts';
import type {
  CivitaiAnalyticsBriefFocus,
  CivitaiAnalyticsBriefLlmInfo,
  CivitaiAnalyticsBriefRecord,
} from '../../shared/civitaiAnalyticsBriefTypes.ts';
import type { CivitaiDigestWindowDays } from '../../shared/civitaiAnalyticsDigestTypes.ts';

interface CivitaiInsightsAiBriefCardProps {
  windowDays: CivitaiDigestWindowDays;
  modelIdFilter: string;
  modelNameFilter: string | null;
}

const FOCUS_OPTIONS: Array<{ id: CivitaiAnalyticsBriefFocus; label: string }> = [
  { id: 'overall', label: 'Overall' },
  { id: 'models', label: 'Models' },
  { id: 'posts', label: 'Posts & Tags' },
  { id: 'monetization', label: 'Buzz & Reach' },
];

function fmtTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/**
 * On-demand Local LLM Performance Brief card for the Civitai Insights tab.
 * Feeds the deterministic SQLite digest into the configured Local LLM, saves briefs
 * for historical comparison, and supports scoped follow-up Q&A grounded in each brief's data.
 */
export const CivitaiInsightsAiBriefCard: React.FC<CivitaiInsightsAiBriefCardProps> = ({
  windowDays,
  modelIdFilter,
  modelNameFilter,
}) => {
  const [llm, setLlm] = useState<CivitaiAnalyticsBriefLlmInfo | null>(null);
  const [briefs, setBriefs] = useState<CivitaiAnalyticsBriefRecord[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [focus, setFocus] = useState<CivitaiAnalyticsBriefFocus>('overall');
  const [customQuestion, setCustomQuestion] = useState('');
  const [followupInput, setFollowupInput] = useState('');
  const [isGenerating, setIsGenerating] = useState(false);
  const [isAskingFollowup, setIsAskingFollowup] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadBriefs = useCallback(async () => {
    try {
      const res = await api.listCivitaiAnalyticsBriefs(15);
      setLlm(res.llm);
      setBriefs(res.items);
      setSelectedId((prev) =>
        prev && res.items.some((b) => b.id === prev) ? prev : (res.items[0]?.id ?? null)
      );
    } catch (err: any) {
      setError(err?.message || 'Failed to load AI performance briefs.');
    }
  }, []);

  useEffect(() => {
    void loadBriefs();
  }, [loadBriefs]);

  const activeBrief = briefs.find((b) => b.id === selectedId) ?? briefs[0] ?? null;

  const handleGenerate = async () => {
    setIsGenerating(true);
    setError(null);
    try {
      const res = await api.generateCivitaiAnalyticsBrief({
        days: windowDays,
        modelId: modelIdFilter || null,
        focus,
        customQuestion: customQuestion.trim() || null,
      });
      setBriefs((prev) => [res.brief, ...prev]);
      setSelectedId(res.brief.id);
      setCustomQuestion('');
    } catch (err: any) {
      setError(err?.message || 'Local LLM analysis failed.');
    } finally {
      setIsGenerating(false);
    }
  };

  const handleFollowup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeBrief || !followupInput.trim() || isAskingFollowup) return;
    setIsAskingFollowup(true);
    setError(null);
    try {
      const res = await api.askCivitaiAnalyticsBriefFollowup(activeBrief.id, followupInput.trim());
      setBriefs((prev) => prev.map((b) => (b.id === res.brief.id ? res.brief : b)));
      setFollowupInput('');
    } catch (err: any) {
      setError(err?.message || 'Follow-up question failed.');
    } finally {
      setIsAskingFollowup(false);
    }
  };

  const handleDelete = async (id: number) => {
    setError(null);
    try {
      await api.deleteCivitaiAnalyticsBrief(id);
      setBriefs((prev) => {
        const next = prev.filter((b) => b.id !== id);
        if (selectedId === id) setSelectedId(next[0]?.id ?? null);
        return next;
      });
    } catch (err: any) {
      setError(err?.message || 'Failed to delete saved brief.');
    }
  };

  return (
    <div className="rounded-xl border border-indigo-500/25 bg-zinc-900/75 overflow-hidden">
      {/* Header & Trigger Controls */}
      <div className="px-4 py-3 border-b border-zinc-800/80 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center shrink-0">
            <Bot className="w-4 h-4 text-indigo-400" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-xs font-semibold text-zinc-100">Local LLM Performance Brief</h3>
              {llm && (
                <span
                  className={`text-[10px] font-mono px-1.5 py-0.5 rounded border ${
                    llm.online
                      ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                      : 'border-zinc-700 bg-zinc-950 text-zinc-400'
                  }`}
                >
                  {llm.online ? llm.selectedModel || 'Connected' : 'Local LLM Offline'}
                </span>
              )}
            </div>
            <p className="text-[11px] text-zinc-400 truncate">
              Grounded analysis for {windowDays}d
              {modelNameFilter ? ` · ${modelNameFilter}` : ' · All Models'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg bg-zinc-950/70 border border-zinc-800 p-0.5">
            {FOCUS_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setFocus(opt.id)}
                className={`px-2 py-1 rounded-md text-[11px] font-medium transition-colors cursor-pointer ${
                  focus === opt.id
                    ? 'bg-zinc-800 text-zinc-100'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void handleGenerate()}
            disabled={isGenerating || llm?.online === false}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isGenerating ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Sparkles className="w-3.5 h-3.5" />
            )}
            <span>{isGenerating ? 'Analyzing...' : 'Analyze with Local LLM'}</span>
          </button>
        </div>
      </div>

      {/* Optional Custom Question Bar */}
      <div className="px-4 py-2 bg-zinc-950/40 border-b border-zinc-800/70 flex flex-wrap items-center gap-2">
        <input
          type="text"
          value={customQuestion}
          onChange={(e) => setCustomQuestion(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !isGenerating && llm?.online !== false) {
              void handleGenerate();
            }
          }}
          maxLength={400}
          placeholder="Optional focus question for this run (e.g., Which tags drove the highest reaction lift?)"
          className="flex-1 min-w-[220px] bg-transparent text-xs text-zinc-200 placeholder:text-zinc-500 focus:outline-none"
        />

        {briefs.length > 0 && (
          <div className="flex items-center gap-1.5">
            <History className="w-3.5 h-3.5 text-zinc-500" />
            <select
              value={activeBrief?.id ?? ''}
              onChange={(e) => setSelectedId(Number(e.target.value))}
              aria-label="Saved performance briefs"
              className="rounded-md bg-zinc-900 border border-zinc-800 px-2 py-1 text-[11px] text-zinc-300 focus:outline-none focus:border-indigo-500 max-w-[240px]"
            >
              {briefs.map((b) => (
                <option key={b.id} value={b.id}>
                  {fmtTimestamp(b.createdAt)} · {b.windowDays}d {b.focus}
                  {b.modelNameFilter ? ` (${b.modelNameFilter})` : ''}
                </option>
              ))}
            </select>
            {activeBrief && (
              <button
                type="button"
                onClick={() => void handleDelete(activeBrief.id)}
                title="Delete saved brief"
                aria-label="Delete saved brief"
                className="p-1 rounded-md text-zinc-500 hover:text-rose-400 hover:bg-zinc-900 transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}
      </div>

      {error && (
        <div className="mx-4 mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 flex items-center gap-2">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* Brief Content */}
      {!activeBrief ? (
        <div className="px-4 py-5 text-xs text-zinc-400">
          {llm?.online === false
            ? 'Start LM Studio or Ollama in Settings to run grounded performance briefs on your local telemetry.'
            : 'Click "Analyze with Local LLM" to generate a saved performance brief grounded in the metrics below.'}
        </div>
      ) : (
        <div className="p-4 space-y-4">
          <div>
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h4 className="text-sm font-semibold text-zinc-100">{activeBrief.brief.headline}</h4>
              <span className="text-[11px] text-zinc-500 tabular-nums">
                {fmtTimestamp(activeBrief.createdAt)} · {activeBrief.windowDays}d · {activeBrief.llmModel} ·{' '}
                {(activeBrief.durationMs / 1000).toFixed(1)}s
              </span>
            </div>
            {activeBrief.customQuestion && (
              <p className="mt-1 text-[11px] text-indigo-300">
                Prompted focus: &ldquo;{activeBrief.customQuestion}&rdquo;
              </p>
            )}
            <p className="mt-1.5 text-xs text-zinc-300 leading-relaxed">{activeBrief.brief.summary}</p>
          </div>

          {activeBrief.brief.rawFallbackText ? (
            <div className="rounded-lg border border-zinc-800 bg-zinc-950/60 p-3 text-xs text-zinc-300 whitespace-pre-wrap leading-relaxed">
              {activeBrief.brief.rawFallbackText}
            </div>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {/* Key Findings */}
              {activeBrief.brief.findings.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-400">
                    Key Findings
                  </div>
                  {activeBrief.brief.findings.map((f, idx) => {
                    const accent =
                      f.sentiment === 'positive'
                        ? 'border-l-emerald-500'
                        : f.sentiment === 'warning'
                        ? 'border-l-amber-500'
                        : 'border-l-indigo-400';
                    return (
                      <div
                        key={idx}
                        className={`rounded-lg border border-zinc-800/90 border-l-2 ${accent} bg-zinc-950/50 p-2.5`}
                      >
                        <div className="text-xs font-medium text-zinc-100">{f.title}</div>
                        <p className="mt-0.5 text-[11px] text-zinc-300 leading-relaxed">{f.detail}</p>
                        {f.evidence && (
                          <div className="mt-1 text-[10px] font-mono text-zinc-400">{f.evidence}</div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Recommended Next Moves */}
              {activeBrief.brief.recommendations.length > 0 && (
                <div className="space-y-2">
                  <div className="text-[11px] font-medium uppercase tracking-wider text-zinc-400">
                    Recommended Next Moves
                  </div>
                  {activeBrief.brief.recommendations.map((r, idx) => {
                    const impactCls =
                      r.impact === 'high'
                        ? 'text-emerald-300 border-emerald-500/30 bg-emerald-500/10'
                        : r.impact === 'low'
                        ? 'text-zinc-400 border-zinc-700 bg-zinc-900'
                        : 'text-indigo-300 border-indigo-500/30 bg-indigo-500/10';
                    return (
                      <div
                        key={idx}
                        className="rounded-lg border border-zinc-800/90 bg-zinc-950/50 p-2.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-medium text-zinc-100">{r.title}</span>
                          <span
                            className={`text-[10px] uppercase font-medium px-1.5 py-0.5 rounded border shrink-0 ${impactCls}`}
                          >
                            {r.impact}
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-zinc-300 leading-relaxed">{r.rationale}</p>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Data Caveats */}
          {activeBrief.brief.caveats.length > 0 && (
            <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2 text-[11px] text-amber-200/90 space-y-0.5">
              {activeBrief.brief.caveats.map((c, idx) => (
                <div key={idx}>• {c}</div>
              ))}
            </div>
          )}

          {/* Scoped Follow-Up Q&A */}
          <div className="border-t border-zinc-800/80 pt-3 space-y-2.5">
            {activeBrief.followups.length > 0 && (
              <div className="space-y-2">
                {activeBrief.followups.map((turn) => (
                  <div
                    key={turn.id}
                    className="rounded-lg border border-zinc-800/80 bg-zinc-950/55 p-2.5 space-y-1.5"
                  >
                    <div className="text-[11px] font-medium text-indigo-300 flex items-center gap-1.5">
                      <MessageSquare className="w-3 h-3 shrink-0" />
                      <span>{turn.question}</span>
                    </div>
                    <p className="text-xs text-zinc-300 whitespace-pre-wrap leading-relaxed">
                      {turn.answer}
                    </p>
                  </div>
                ))}
              </div>
            )}

            <form onSubmit={handleFollowup} className="flex items-center gap-2">
              <input
                type="text"
                value={followupInput}
                onChange={(e) => setFollowupInput(e.target.value)}
                disabled={isAskingFollowup || llm?.online === false}
                maxLength={600}
                placeholder="Ask a follow-up grounded in this brief's data..."
                className="flex-1 rounded-lg bg-zinc-950/75 border border-zinc-800 focus:border-indigo-500 px-3 py-1.5 text-xs text-zinc-200 placeholder:text-zinc-500 focus:outline-none disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={isAskingFollowup || !followupInput.trim() || llm?.online === false}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-100 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {isAskingFollowup ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Send className="w-3.5 h-3.5" />
                )}
                <span>Ask</span>
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
