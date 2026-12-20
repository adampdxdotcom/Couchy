import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  FileText,
  Loader2,
  MessageSquare,
  RotateCcw,
  Send,
  User,
} from 'lucide-react';
import type {
  CivitaiAdvisorArticleDraft,
  CivitaiAdvisorChatTurn,
} from '../../../shared/civitaiAnalyticsBriefTypes.ts';
import type { CivitaiAdvisorChartSpec } from '../../../shared/civitaiAdvisorChartTypes.ts';
import type { CivitaiDigestWindowDays } from '../../../shared/civitaiAnalyticsDigestTypes.ts';
import { CivitaiAdvisorInlineChart } from './CivitaiAdvisorInlineChart.tsx';
import { CivitaiArticleDraftModal } from './CivitaiArticleDraftModal.tsx';
import { CivitaiChatReplyText } from './CivitaiChatReplyText.tsx';
import {
  askCivitaiAdvisorChat,
  clearCivitaiAdvisorChat,
  loadCivitaiAdvisorChat,
  setAdvisorChatDraft,
  useCivitaiAdvisorChatStore,
} from './civitaiAdvisorChatStore.ts';

interface CivitaiAdvisorLiveChatCardProps {
  windowDays: CivitaiDigestWindowDays;
  modelIdFilter: string;
  modelNameFilter: string | null;
  onOpenArticleDraft?: (draft: CivitaiAdvisorArticleDraft) => void;
}

const STARTER_PROMPTS = [
  'How did my most recent posts perform?',
  'Which model is earning the most Buzz?',
  'Which visual tags get the highest reactions?',
  'Compare my civitai.com vs civitai.red posts',
];

function fmtShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/**
 * Standalone live-data Local LLM chat panel for the Civitai Advisor tab.
 * Queries fresh local SQLite telemetry + read-only lookup tools on every message
 * with no fixed message limit and a one-click New Chat reset.
 */
export const CivitaiAdvisorLiveChatCard: React.FC<CivitaiAdvisorLiveChatCardProps> = ({
  windowDays,
  modelIdFilter,
  modelNameFilter,
  onOpenArticleDraft,
}) => {
  const {
    llm,
    turns,
    draft,
    isAsking,
    pendingQuestion,
    isClearing,
    serverInFlightActive,
    error,
  } = useCivitaiAdvisorChatStore();

  const [draftTargetTurn, setDraftTargetTurn] = useState<CivitaiAdvisorChatTurn | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const llmOffline = llm?.online === false;
  const hasMessages = turns.length > 0 || Boolean(pendingQuestion);

  useEffect(() => {
    void loadCivitaiAdvisorChat();
  }, []);

  // Poll gently if the page was refreshed mid-LLM reply
  useEffect(() => {
    if (!serverInFlightActive) return;
    const timer = setInterval(() => {
      void loadCivitaiAdvisorChat();
    }, 2000);
    return () => clearInterval(timer);
  }, [serverInFlightActive]);

  // Keep latest reply or thinking indicator scrolled into view
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [turns.length, pendingQuestion]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void askCivitaiAdvisorChat({ question: draft, windowDays, modelIdFilter });
  };

  const handleStarterPrompt = (prompt: string) => {
    if (isAsking || llmOffline) return;
    void askCivitaiAdvisorChat({ question: prompt, windowDays, modelIdFilter });
  };

  return (
    <div className="rounded-xl border border-indigo-500/25 bg-zinc-900/75 overflow-hidden flex flex-col h-[560px] xl:h-[calc(100vh-220px)] xl:min-h-[540px] xl:max-h-[780px] xl:sticky xl:top-4">
      {/* Header */}
      <div className="px-4 py-3 border-b border-zinc-800/80 flex items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-7 h-7 rounded-lg bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center shrink-0">
            <MessageSquare className="w-4 h-4 text-indigo-400" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-xs font-semibold text-zinc-100">Live Data Chat</h3>
              {llm && (
                <span
                  className={`text-[10px] font-mono px-1.5 py-0.5 rounded border truncate max-w-[180px] ${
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
              Live SQLite telemetry · {windowDays}d
              {modelNameFilter ? ` · ${modelNameFilter}` : ' · All Models'}
            </p>
          </div>
        </div>

        {turns.length > 0 && (
          <button
            type="button"
            disabled={isAsking || isClearing}
            onClick={() => void clearCivitaiAdvisorChat()}
            title="Clear chat history and start a fresh thread"
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-950/70 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-zinc-300 transition-colors cursor-pointer disabled:opacity-50 shrink-0"
          >
            {isClearing ? (
              <Loader2 className="w-3 h-3 animate-spin" />
            ) : (
              <RotateCcw className="w-3 h-3" />
            )}
            <span>New Chat</span>
          </button>
        )}
      </div>

      {error && (
        <div className="mx-4 mt-3 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 flex items-center gap-2 shrink-0">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0 text-rose-400" />
          <span>{error}</span>
        </div>
      )}

      {/* Scrollable Chat Thread */}
      <div ref={scrollRef} className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
        {!hasMessages ? (
          <div className="h-full flex flex-col justify-center items-start gap-3 py-4">
            <div className="space-y-1">
              <div className="text-xs font-medium text-zinc-200">
                Ask directly against your live Civitai stats
              </div>
              <p className="text-[11px] text-zinc-400 leading-relaxed">
                {llmOffline
                  ? 'Start LM Studio or Ollama in Settings to chat directly with your synced Civitai models, posts, visual tags, and Buzz data.'
                  : 'Every question reads fresh local telemetry and can look up individual posts, models, and dates—no overview brief needed.'}
              </p>
            </div>

            {!llmOffline && (
              <div className="flex flex-wrap gap-1.5">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={isAsking}
                    onClick={() => handleStarterPrompt(prompt)}
                    className="text-left text-[11px] text-zinc-300 hover:text-zinc-100 bg-zinc-950/75 hover:bg-zinc-800/80 border border-zinc-800 hover:border-indigo-500/40 rounded-lg px-2.5 py-1.5 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          <>
            {turns.map((turn) => (
              <React.Fragment key={turn.id}>
                {/* User bubble */}
                <div className="flex flex-col items-end gap-1">
                  <div className="flex items-center gap-1 text-[10px] text-zinc-500 px-1">
                    <span>You</span>
                    {turn.createdAt && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{fmtShortTime(turn.createdAt)}</span>
                      </>
                    )}
                    <User className="w-3 h-3 text-indigo-400" />
                  </div>
                  <div className="max-w-[85%] rounded-xl rounded-tr-xs border border-indigo-500/35 bg-indigo-600/20 px-3 py-2 text-xs text-indigo-100 leading-relaxed whitespace-pre-wrap">
                    {turn.question}
                  </div>
                </div>

                {/* Assistant bubble */}
                <div className="flex flex-col items-start gap-1">
                  <div className="flex items-center gap-1.5 text-[10px] text-zinc-500 px-1">
                    <Bot className="w-3 h-3 text-indigo-400" />
                    <span className="font-mono truncate max-w-[180px]">
                      {turn.llmModel || 'Local LLM'}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{turn.windowDays}d</span>
                  </div>
                  <div className="max-w-[92%] w-full rounded-xl rounded-tl-xs border border-zinc-800 bg-zinc-950/75 px-3 py-2 text-xs text-zinc-300 leading-relaxed">
                    <CivitaiChatReplyText text={turn.answer} />
                    {Array.isArray(turn.charts) &&
                      turn.charts.map((chart) => (
                        <CivitaiAdvisorInlineChart key={chart.id} chart={chart} />
                      ))}
                  </div>
                  {onOpenArticleDraft && !llmOffline && (
                    <button
                      type="button"
                      disabled={isAsking}
                      onClick={() => setDraftTargetTurn(turn)}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-medium text-zinc-400 hover:text-indigo-200 bg-zinc-950/60 hover:bg-indigo-500/15 border border-zinc-800/80 hover:border-indigo-500/40 transition-colors cursor-pointer disabled:opacity-40"
                      title="Draft a Civitai article from this conversation up to this reply"
                    >
                      <FileText className="w-2.5 h-2.5" />
                      <span>Turn into Article Draft</span>
                    </button>
                  )}
                </div>
              </React.Fragment>
            ))}

            {/* Optimistic pending turn */}
            {pendingQuestion && (
              <>
                <div className="flex flex-col items-end gap-1">
                  <div className="flex items-center gap-1 text-[10px] text-zinc-500 px-1">
                    <span>You</span>
                    <User className="w-3 h-3 text-indigo-400" />
                  </div>
                  <div className="max-w-[85%] rounded-xl rounded-tr-xs border border-indigo-500/35 bg-indigo-600/20 px-3 py-2 text-xs text-indigo-100 leading-relaxed whitespace-pre-wrap">
                    {pendingQuestion}
                  </div>
                </div>

                <div className="flex flex-col items-start gap-1">
                  <div className="flex items-center gap-1 text-[10px] text-zinc-500 px-1">
                    <Bot className="w-3 h-3 text-indigo-400" />
                    <span>Local LLM</span>
                  </div>
                  <div className="inline-flex items-center gap-2 rounded-xl rounded-tl-xs border border-zinc-800 bg-zinc-950/75 px-3 py-2 text-xs text-zinc-400">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                    <span>Querying live data…</span>
                  </div>
                </div>
              </>
            )}
          </>
        )}
      </div>

      {/* Pinned Input Bar */}
      <form
        onSubmit={handleSubmit}
        className="px-4 py-3 border-t border-zinc-800/80 bg-zinc-950/40 flex items-center gap-2 shrink-0"
      >
        <input
          type="text"
          value={draft}
          onChange={(e) => setAdvisorChatDraft(e.target.value)}
          disabled={isAsking || llmOffline}
          maxLength={600}
          placeholder={
            llmOffline
              ? 'Connect LM Studio or Ollama in Settings to chat...'
              : 'Ask anything about your models, posts, tags, or Buzz...'
          }
          className="flex-1 rounded-lg bg-zinc-950/80 border border-zinc-800 focus:border-indigo-500 px-3 py-1.5 text-xs text-zinc-200 placeholder:text-zinc-500 focus:outline-none disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={isAsking || !draft.trim() || llmOffline}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-xs font-medium text-white transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed shrink-0"
        >
          {isAsking ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Send className="w-3.5 h-3.5" />
          )}
          <span>Ask</span>
        </button>
      </form>

      <CivitaiArticleDraftModal
        targetTurn={draftTargetTurn}
        turnsIncludedCount={
          draftTargetTurn
            ? Math.min(16, turns.filter((t) => t.id <= draftTargetTurn.id).length)
            : 0
        }
        eligibleCharts={(() => {
          if (!draftTargetTurn) return [];
          const out: CivitaiAdvisorChartSpec[] = [];
          const seen = new Set<string>();
          for (const t of turns.filter((x) => x.id <= draftTargetTurn.id).slice(-16)) {
            for (const c of t.charts || []) {
              if (!c?.id || seen.has(c.id)) continue;
              seen.add(c.id);
              out.push(c);
            }
          }
          return out;
        })()}
        onClose={() => setDraftTargetTurn(null)}
        onDraftReady={(articleDraft) => {
          setDraftTargetTurn(null);
          onOpenArticleDraft?.(articleDraft);
        }}
      />
    </div>
  );
};
