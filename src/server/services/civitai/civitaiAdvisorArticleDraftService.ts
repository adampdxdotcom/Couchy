import { db } from '../../db.ts';
import { postChatCompletion, type LlmChatMessage } from '../llm/llmClientService.ts';
import type {
  CivitaiAdvisorArticleDraft,
  CivitaiAdvisorArticleTone,
} from '../../../shared/civitaiAnalyticsBriefTypes.ts';
import {
  CivitaiAnalyticsBriefError,
  resolveDefaultLlmInfo,
  type BriefServiceDeps,
} from './civitaiAnalyticsBriefService.ts';

// 4-minute ceiling gives slower local LLMs plenty of room for multi-turn context + long-form output
export const ARTICLE_DRAFT_TIMEOUT_MS = 240_000;
const MAX_CONTEXT_TURNS = 16;
const MAX_CONTEXT_CHARS = 14_000;

interface ChatTurnRecord {
  id: number;
  question: string;
  answer: string;
  window_days?: number;
  model_id_filter?: string | null;
  created_at?: string;
}

export function normalizeArticleTone(raw: unknown): CivitaiAdvisorArticleTone {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'breakdown') return 'breakdown';
  if (s === 'recap') return 'recap';
  return 'musing';
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatInlineMarkdown(raw: string): string {
  let html = escapeHtml(raw);
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  return html;
}

/**
 * Safely converts plain Markdown into sanitized TipTap/Civitai-compatible HTML.
 * Escapes all raw HTML first so LLM output cannot inject arbitrary markup.
 */
export function markdownToArticleHtml(markdown: string): string {
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
  const blocks: string[] = [];
  let paragraphLines: string[] = [];
  let listType: 'ul' | 'ol' | null = null;
  let listItems: string[] = [];

  const flushParagraph = () => {
    if (paragraphLines.length === 0) return;
    const text = paragraphLines.join(' ').trim();
    if (text) blocks.push(`<p>${formatInlineMarkdown(text)}</p>`);
    paragraphLines = [];
  };

  const flushList = () => {
    if (!listType || listItems.length === 0) return;
    blocks.push(`<${listType}>${listItems.map((i) => `<li>${i}</li>`).join('')}</${listType}>`);
    listType = null;
    listItems = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      flushParagraph();
      flushList();
      continue;
    }

    if (/^---+$/.test(line) || /^\*\*\*+$/.test(line)) {
      flushParagraph();
      flushList();
      blocks.push('<hr>');
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(line);
    if (headingMatch) {
      flushParagraph();
      flushList();
      const level = headingMatch[1].length === 1 ? 'h2' : headingMatch[1].length === 2 ? 'h2' : 'h3';
      blocks.push(`<${level}>${formatInlineMarkdown(headingMatch[2].trim())}</${level}>`);
      continue;
    }

    const quoteMatch = /^>\s*(.+)$/.exec(line);
    if (quoteMatch) {
      flushParagraph();
      flushList();
      blocks.push(`<blockquote><p>${formatInlineMarkdown(quoteMatch[1].trim())}</p></blockquote>`);
      continue;
    }

    const ulMatch = /^[-*•]\s+(.+)$/.exec(line);
    if (ulMatch) {
      flushParagraph();
      if (listType && listType !== 'ul') flushList();
      listType = 'ul';
      listItems.push(formatInlineMarkdown(ulMatch[1].trim()));
      continue;
    }

    const olMatch = /^\d+\.\s+(.+)$/.exec(line);
    if (olMatch) {
      flushParagraph();
      if (listType && listType !== 'ol') flushList();
      listType = 'ol';
      listItems.push(formatInlineMarkdown(olMatch[1].trim()));
      continue;
    }

    flushList();
    paragraphLines.push(line);
  }

  flushParagraph();
  flushList();

  return blocks.join('\n');
}

/**
 * Selects up to `maxTurns` chronological chat turns ending at the target turn,
 * prioritizing the newest turns while staying inside `maxChars` so local LLM context stays healthy.
 */
export function selectBudgetedChatTurns(
  chronologicalTurns: ChatTurnRecord[],
  maxTurns = MAX_CONTEXT_TURNS,
  maxChars = MAX_CONTEXT_CHARS
): ChatTurnRecord[] {
  if (chronologicalTurns.length === 0) return [];
  const windowSlice = chronologicalTurns.slice(-maxTurns);
  const picked: ChatTurnRecord[] = [];
  let usedChars = 0;

  // Walk newest -> oldest so the clicked reply and most recent context are always preserved
  for (let i = windowSlice.length - 1; i >= 0; i--) {
    const turn = windowSlice[i];
    const turnLen = turn.question.length + turn.answer.length + 40;
    if (picked.length > 0 && usedChars + turnLen > maxChars) break;

    if (picked.length === 0 && turnLen > maxChars) {
      // Always keep at least the focal turn, trimming only if unusually huge
      const maxAns = Math.max(800, maxChars - Math.min(turn.question.length, 600) - 40);
      picked.push({
        ...turn,
        question: turn.question.slice(0, 600),
        answer: turn.answer.slice(0, maxAns),
      });
      break;
    }

    picked.push(turn);
    usedChars += turnLen;
  }

  return picked.reverse();
}

function getToneGuidance(tone: CivitaiAdvisorArticleTone): string {
  switch (tone) {
    case 'breakdown':
      return 'Write a practical, concise creator breakdown with clear takeaways, what worked, and what to try next.';
    case 'recap':
      return 'Write a warm, grounded creator recap / journal update highlighting recent momentum, standout releases, and next steps.';
    default:
      return 'Write a conversational, reflective creator "musing" reflecting on how a recent photo set, character, or model landed and what surprised you.';
  }
}

export function buildAdvisorArticlePromptMessages(params: {
  turns: ChatTurnRecord[];
  tone: CivitaiAdvisorArticleTone;
  angleNote?: string | null;
  nowIso: string;
}): LlmChatMessage[] {
  const { turns, tone, angleNote, nowIso } = params;
  const dateLabel = nowIso.slice(0, 10);

  const transcript = turns
    .map((t, idx) => {
      const marker = idx === turns.length - 1 ? ' [FOCAL TURN]' : '';
      return `Turn ${idx + 1}${marker}\nCreator: ${t.question.trim()}\nAdvisor: ${t.answer.trim()}`;
    })
    .join('\n\n---\n\n');

  const systemPrompt = [
    'You are helping an AI image & LoRA creator draft a Civitai article based on their recent analytics chat.',
    getToneGuidance(tone),
    'Rules:',
    '- Write in a natural, authentic first-person creator voice ("I", "my").',
    '- Ground every number, model name, tag, and observation strictly in the conversation below. Never invent stats, dates, or URLs.',
    '- Avoid generic AI clichés ("dive into", "tapestry", "delve", "game-changer", "in today\'s landscape", "let\'s unpack").',
    '- Keep it readable and punchy (roughly 350–700 words) with 2–4 short `##` section headings and bullet points where helpful.',
    '- Do NOT include the main article title as a heading inside `bodyMarkdown`.',
    '- Return ONLY valid JSON with this exact shape:',
    '  {"title":"...","tags":["tag1","tag2"],"bodyMarkdown":"..."}',
    '- Include 3 to 6 concise, lowercase Civitai tags relevant to the topic.',
  ].join('\n');

  const userLines = [
    `Date: ${dateLabel}`,
    `Requested style: ${tone}`,
    angleNote?.trim() ? `Creator's personal note / angle to weave in: ${angleNote.trim()}` : null,
    'Use the full conversation context below, centering the article primarily around the [FOCAL TURN] while weaving in earlier context where relevant:',
    '',
    transcript,
  ].filter((l) => l !== null);

  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userLines.join('\n') },
  ];
}

/**
 * Parses LLM JSON output (with resilient fallback to plain Markdown) into
 * clean article title, normalized tags, and sanitized TipTap HTML.
 */
export function parseAdvisorArticleOutput(rawContent: string): {
  title: string;
  tags: string[];
  contentHtml: string;
} {
  // Strip reasoning traces like <think>...</think> if emitted by reasoning models
  const cleaned = String(rawContent || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();

  const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(cleaned);
  const candidate = (fenceMatch ? fenceMatch[1] : cleaned).trim();

  const tryExtractJson = (text: string): Record<string, any> | null => {
    try {
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      const firstBrace = text.indexOf('{');
      const lastBrace = text.lastIndexOf('}');
      if (firstBrace >= 0 && lastBrace > firstBrace) {
        try {
          const parsed = JSON.parse(text.slice(firstBrace, lastBrace + 1));
          return parsed && typeof parsed === 'object' ? parsed : null;
        } catch {
          return null;
        }
      }
      return null;
    }
  };

  const parsed = tryExtractJson(candidate);
  if (parsed && typeof parsed.bodyMarkdown === 'string' && parsed.bodyMarkdown.trim()) {
    const title =
      typeof parsed.title === 'string' && parsed.title.trim()
        ? parsed.title.trim().slice(0, 140)
        : 'Creator Notes & Musings';
    const tags = Array.isArray(parsed.tags)
      ? Array.from(
          new Set(
            parsed.tags
              .map((t: unknown) => String(t || '').trim().toLowerCase())
              .filter(Boolean)
          )
        ).slice(0, 8)
      : [];
    return {
      title,
      tags,
      contentHtml: markdownToArticleHtml(parsed.bodyMarkdown),
    };
  }

  // Fallback: treat plain Markdown response directly as article body
  const lines = cleaned.split('\n');
  let title = 'Creator Notes & Musings';
  let bodyStart = 0;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const h1 = /^#\s+(.+)$/.exec(trimmed);
    if (h1) {
      title = h1[1].trim().slice(0, 140);
      bodyStart = i + 1;
    }
    break;
  }
  const bodyMd = lines.slice(bodyStart).join('\n').trim() || cleaned;
  return {
    title,
    tags: [],
    contentHtml: markdownToArticleHtml(bodyMd),
  };
}

/**
 * Generates a Civitai article draft from Advisor chat history up to `turnId` (inclusive),
 * using a budgeted multi-turn context window and a 4-minute local LLM timeout.
 */
export async function generateArticleDraftFromAdvisorChat(params: {
  turnId?: number | null;
  tone?: CivitaiAdvisorArticleTone;
  angleNote?: string | null;
  deps?: BriefServiceDeps;
}): Promise<CivitaiAdvisorArticleDraft> {
  const tone = normalizeArticleTone(params.tone);
  const angleNote = typeof params.angleNote === 'string' ? params.angleNote.trim().slice(0, 400) : null;
  const nowIso = params.deps?.nowIso ?? new Date().toISOString();

  const hasTargetTurn =
    params.turnId !== null && params.turnId !== undefined && Number.isInteger(Number(params.turnId));
  const rawRows = hasTargetTurn
    ? (db
        .prepare(
          `SELECT id, question, answer, window_days, model_id_filter, created_at
           FROM civitai_advisor_chat_messages
           WHERE id <= ?
           ORDER BY id DESC
           LIMIT ?`
        )
        .all(Number(params.turnId), MAX_CONTEXT_TURNS) as ChatTurnRecord[])
    : (db
        .prepare(
          `SELECT id, question, answer, window_days, model_id_filter, created_at
           FROM civitai_advisor_chat_messages
           ORDER BY id DESC
           LIMIT ?`
        )
        .all(MAX_CONTEXT_TURNS) as ChatTurnRecord[]);

  const chronological = rawRows.reverse();
  const turns = selectBudgetedChatTurns(chronological, MAX_CONTEXT_TURNS, MAX_CONTEXT_CHARS);
  if (turns.length === 0) {
    throw new CivitaiAnalyticsBriefError(
      'No Advisor chat messages found to draft an article from.',
      400
    );
  }

  const llmInfo = await (params.deps?.statusFn ?? resolveDefaultLlmInfo)();
  if (!llmInfo.online) {
    throw new CivitaiAnalyticsBriefError(
      llmInfo.error || 'Local LLM server is offline. Start LM Studio or Ollama and verify Settings.',
      503
    );
  }
  const model = llmInfo.selectedModel || 'local-model';
  const messages = buildAdvisorArticlePromptMessages({ turns, tone, angleNote, nowIso });

  const chatFn = params.deps?.chatCompletionFn ?? postChatCompletion;
  const completion = await chatFn({
    baseUrl: llmInfo.baseUrl,
    model,
    messages,
    temperature: 0.55,
    maxTokens: 2200,
    timeoutMs: ARTICLE_DRAFT_TIMEOUT_MS,
  });

  if (!completion.content.trim()) {
    throw new CivitaiAnalyticsBriefError('Local LLM returned an empty article draft.', 502);
  }

  const parsed = parseAdvisorArticleOutput(completion.content);
  return {
    title: parsed.title,
    tags: parsed.tags,
    contentHtml: parsed.contentHtml,
    llmModel: completion.modelUsed || model,
    turnsUsed: turns.length,
    createdAt: nowIso,
  };
}
