import React, { useEffect, useRef } from 'react';
import { Bot, Loader2, MessageSquare, Send, User } from 'lucide-react';
import type { CivitaiAnalyticsBriefFollowup } from '../../../shared/civitaiAnalyticsBriefTypes.ts';

interface CivitaiBriefFollowupChatProps {
  briefId: number;
  followups: CivitaiAnalyticsBriefFollowup[];
  pendingQuestion: string | null;
  inputValue: string;
  isAsking: boolean;
  llmOffline: boolean;
  maxFollowups?: number;
  onChangeInput: (value: string) => void;
  onSubmit: (e: React.FormEvent) => void;
}

function fmtShortTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

/**
 * Safely converts simple inline markdown (**bold**, *italic*, `code`) into React nodes.
 */
function renderInlineMarkdown(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  const tokenRe = /(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`]+`)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(
        <strong key={key++} className="font-semibold text-zinc-100">
          {token.slice(2, -2)}
        </strong>
      );
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(
        <em key={key++} className="italic text-zinc-200">
          {token.slice(1, -1)}
        </em>
      );
    } else if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(
        <code
          key={key++}
          className="px-1 py-0.5 rounded bg-zinc-950 border border-zinc-800 font-mono text-[11px] text-indigo-200"
        >
          {token.slice(1, -1)}
        </code>
      );
    }
    lastIndex = match.index + token.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

/**
 * Renders multi-paragraph / bulleted assistant replies cleanly without raw HTML injection.
 */
function FormattedReply({ text }: { text: string }) {
  const blocks = text
    .trim()
    .split(/\n{2,}/)
    .filter(Boolean);

  return (
    <div className="space-y-2">
      {blocks.map((block, bIdx) => {
        const lines = block.split('\n').map((l) => l.trimEnd());
        const isBulletBlock = lines.every((l) => /^[-*•]\s+/.test(l.trim()));

        if (isBulletBlock) {
          return (
            <ul key={bIdx} className="list-disc pl-4 space-y-1">
              {lines.map((line, lIdx) => (
                <li key={lIdx}>{renderInlineMarkdown(line.trim().replace(/^[-*•]\s+/, ''))}</li>
              ))}
            </ul>
          );
        }

        return (
          <p key={bIdx} className="whitespace-pre-wrap">
            {lines.map((line, lIdx) => (
              <React.Fragment key={lIdx}>
                {lIdx > 0 && <br />}
                {renderInlineMarkdown(line)}
              </React.Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}

/**
 * Scrollable back-and-forth follow-up chat thread scoped to a saved Civitai analytics brief.
 */
export const CivitaiBriefFollowupChat: React.FC<CivitaiBriefFollowupChatProps> = ({
  briefId,
  followups,
  pendingQuestion,
  inputValue,
  isAsking,
  llmOffline,
  maxFollowups = 10,
  onChangeInput,
  onSubmit,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const hasMessages = followups.length > 0 || Boolean(pendingQuestion);
  const atLimit = followups.length >= maxFollowups;

  // Keep the latest message or pending indicator scrolled into view
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [briefId, followups.length, pendingQuestion]);

  return (
    <div className="border-t border-zinc-800/80 pt-3 space-y-2.5">
      {hasMessages && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-[11px] text-zinc-400">
            <div className="flex items-center gap-1.5 font-medium text-zinc-300">
              <MessageSquare className="w-3.5 h-3.5 text-indigo-400" />
              <span>Follow-Up Chat</span>
              <span className="font-mono tabular-nums text-[10px] text-zinc-500">
                ({followups.length}/{maxFollowups})
              </span>
            </div>
            <span className="text-[10px] text-zinc-500">
              Scrollable thread · grounded in this brief&apos;s snapshot
            </span>
          </div>

          <div
            ref={scrollRef}
            className="max-h-96 overflow-y-auto rounded-lg border border-zinc-800/80 bg-zinc-950/60 p-3 space-y-3"
          >
            {followups.map((turn) => (
              <React.Fragment key={turn.id}>
                {/* User message bubble (right-aligned) */}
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

                {/* Assistant reply bubble (left-aligned) */}
                <div className="flex flex-col items-start gap-1">
                  <div className="flex items-center gap-1 text-[10px] text-zinc-500 px-1">
                    <Bot className="w-3 h-3 text-indigo-400" />
                    <span className="font-mono truncate max-w-[220px]">
                      {turn.llmModel || 'Local LLM'}
                    </span>
                  </div>
                  <div className="max-w-[92%] rounded-xl rounded-tl-xs border border-zinc-800 bg-zinc-900/90 px-3 py-2 text-xs text-zinc-300 leading-relaxed">
                    <FormattedReply text={turn.answer} />
                  </div>
                </div>
              </React.Fragment>
            ))}

            {/* Optimistic pending turn while awaiting Local LLM reply */}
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
                  <div className="inline-flex items-center gap-2 rounded-xl rounded-tl-xs border border-zinc-800 bg-zinc-900/90 px-3 py-2 text-xs text-zinc-400">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-400" />
                    <span>Thinking…</span>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      <form onSubmit={onSubmit} className="flex items-center gap-2">
        <input
          type="text"
          value={inputValue}
          onChange={(e) => onChangeInput(e.target.value)}
          disabled={isAsking || llmOffline || atLimit}
          maxLength={600}
          placeholder={
            atLimit
              ? `Reached ${maxFollowups}-question limit for this brief. Run a fresh analysis to continue.`
              : "Ask a follow-up grounded in this brief's data..."
          }
          className="flex-1 rounded-lg bg-zinc-950/75 border border-zinc-800 focus:border-indigo-500 px-3 py-1.5 text-xs text-zinc-200 placeholder:text-zinc-500 focus:outline-none disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={isAsking || !inputValue.trim() || llmOffline || atLimit}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-medium text-zinc-100 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {isAsking ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Send className="w-3.5 h-3.5" />
          )}
          <span>Ask</span>
        </button>
      </form>
    </div>
  );
};
