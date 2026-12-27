import crypto from 'node:crypto';
import { db } from '../../../db.ts';
import { postChatCompletionWithTools } from '../../llm/llmClientService.ts';
import type { CivitaiAdvisorChartSpec } from '../../../../shared/civitaiAdvisorChartTypes.ts';
import type {
  CivitaiAdvisorChatListResponse,
  CivitaiAdvisorChatTurn,
} from '../../../../shared/civitaiAnalyticsBriefTypes.ts';
import type { CivitaiDigestWindowDays } from '../../../../shared/civitaiAnalyticsDigestTypes.ts';
import {
  buildCivitaiAnalyticsDigest,
  normalizeDigestWindowDays,
} from './civitaiAnalyticsDigestService.ts';
import {
  buildCompactDigestForLlm,
  buildLiveAdvisorChatPromptMessages,
} from './civitaiAnalyticsBriefPrompt.ts';
import {
  CivitaiAnalyticsBriefError,
  resolveDefaultLlmInfo,
  runFollowupWithTools,
  type BriefServiceDeps,
} from './civitaiAnalyticsBriefService.ts';
import { getActiveCampaignsAdvisorSnapshot } from '../campaigns/civitaiCampaignService.ts';

const LIVE_CHAT_TIMEOUT_MS = 90_000;
const CONTEXT_HISTORY_TURNS = 6;

// Tracks an in-flight live chat turn so page reloads/tab switches keep showing progress
let activeLiveChatRun: { token: string; question: string } | null = null;

function parseChartsJson(raw: unknown): CivitaiAdvisorChartSpec[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CivitaiAdvisorChartSpec[]) : [];
  } catch {
    return [];
  }
}

function mapChatRow(row: any): CivitaiAdvisorChatTurn {
  return {
    id: Number(row.id),
    question: String(row.question || ''),
    answer: String(row.answer || ''),
    windowDays: normalizeDigestWindowDays(row.window_days),
    modelIdFilter: row.model_id_filter ?? null,
    llmModel: String(row.llm_model || 'local-model'),
    createdAt: String(row.created_at || ''),
    charts: parseChartsJson(row.charts_json),
  };
}

/**
 * Lists recent standalone Advisor live-data chat turns alongside live Local LLM readiness.
 */
export async function listCivitaiAdvisorChatMessages(options?: {
  limit?: number;
  deps?: BriefServiceDeps;
}): Promise<CivitaiAdvisorChatListResponse> {
  const limit = Math.min(200, Math.max(1, Number(options?.limit) || 60));
  const llm = await (options?.deps?.statusFn ?? resolveDefaultLlmInfo)();

  // Fetch newest N rows then return chronologically (oldest -> newest) for chat rendering
  const rows = db
    .prepare(
      `SELECT id, question, answer, window_days, model_id_filter, llm_model, created_at, charts_json
       FROM civitai_advisor_chat_messages
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(limit) as any[];

  return {
    llm,
    items: rows.reverse().map(mapChatRow),
    inFlight: {
      pendingQuestion: activeLiveChatRun?.question ?? null,
    },
  };
}

/**
 * Answers a creator analytics question directly against fresh local SQLite telemetry
 * (fresh compact digest + read-only SQLite lookup tools) with no fixed message limit.
 */
export async function askCivitaiAdvisorLiveChat(params: {
  question: string;
  windowDays?: number;
  modelIdFilter?: string | null;
  timeZone?: string | null;
  deps?: BriefServiceDeps;
}): Promise<CivitaiAdvisorChatTurn> {
  const question = String(params.question || '').trim().slice(0, 600);
  if (!question) {
    throw new CivitaiAnalyticsBriefError('Please enter a question.', 400);
  }

  const windowDays: CivitaiDigestWindowDays = normalizeDigestWindowDays(params.windowDays ?? 30);
  const modelIdFilter = params.modelIdFilter?.trim() || null;
  const nowIso = params.deps?.nowIso ?? new Date().toISOString();

  const llmInfo = await (params.deps?.statusFn ?? resolveDefaultLlmInfo)();
  if (!llmInfo.online) {
    throw new CivitaiAnalyticsBriefError(
      llmInfo.error || 'Local LLM server is offline. Start LM Studio or Ollama and verify Settings.',
      503
    );
  }
  const model = llmInfo.selectedModel || 'local-model';

  // Always compute a fresh digest straight from local SQLite so answers reflect live synced stats
  const digest = buildCivitaiAnalyticsDigest({
    windowDays,
    modelIdFilter,
    nowIso,
  });
  const compactDigestJson = JSON.stringify(buildCompactDigestForLlm(digest, 'overall'));

  const priorRows = db
    .prepare(
      `SELECT question, answer
       FROM civitai_advisor_chat_messages
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(CONTEXT_HISTORY_TURNS) as Array<{ question: string; answer: string }>;
  const priorTurns = priorRows.reverse();

  const usePlainLegacyFn = Boolean(params.deps?.chatCompletionFn && !params.deps?.chatWithToolsFn);

  const activeCampaignsSnapshot = getActiveCampaignsAdvisorSnapshot(nowIso);
  const activeCampaignsJson = activeCampaignsSnapshot.hasActiveCampaigns
    ? JSON.stringify(activeCampaignsSnapshot.campaigns)
    : null;

  const fallbackMessages = buildLiveAdvisorChatPromptMessages({
    compactDigestJson,
    activeCampaignsJson,
    priorTurns,
    question,
    nowIso,
    timeZone: params.timeZone,
    toolsEnabled: false,
  });

  const toolMessages = usePlainLegacyFn
    ? fallbackMessages
    : buildLiveAdvisorChatPromptMessages({
        compactDigestJson,
        activeCampaignsJson,
        priorTurns,
        question,
        nowIso,
        timeZone: params.timeZone,
        toolsEnabled: true,
      });

  const runToken = crypto.randomUUID();
  activeLiveChatRun = { token: runToken, question };
  let completion: { content: string; modelUsed: string; charts?: CivitaiAdvisorChartSpec[] };
  try {
    if (usePlainLegacyFn && params.deps?.chatCompletionFn) {
      completion = await params.deps.chatCompletionFn({
        baseUrl: llmInfo.baseUrl,
        model,
        messages: fallbackMessages,
        temperature: 0.25,
        maxTokens: 900,
        timeoutMs: LIVE_CHAT_TIMEOUT_MS,
      });
    } else {
      completion = await runFollowupWithTools({
        baseUrl: llmInfo.baseUrl,
        model,
        initialMessages: toolMessages,
        fallbackMessages,
        nowIso,
        timeZone: params.timeZone,
        chatWithToolsFn: params.deps?.chatWithToolsFn ?? postChatCompletionWithTools,
      });
    }
  } finally {
    if (activeLiveChatRun?.token === runToken) {
      activeLiveChatRun = null;
    }
  }

  const answer = completion.content.trim();
  if (!answer) {
    throw new CivitaiAnalyticsBriefError('Local LLM returned an empty answer.', 502);
  }

  const llmModel = completion.modelUsed || model;
  const chartsJson = JSON.stringify(completion.charts ?? []);
  const info = db
    .prepare(
      `INSERT INTO civitai_advisor_chat_messages
         (question, answer, window_days, model_id_filter, llm_model, created_at, charts_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(question, answer, windowDays, modelIdFilter, llmModel, nowIso, chartsJson);

  const savedRow = db
    .prepare(
      `SELECT id, question, answer, window_days, model_id_filter, llm_model, created_at, charts_json
       FROM civitai_advisor_chat_messages
       WHERE id = ?`
    )
    .get(Number(info.lastInsertRowid));

  return mapChatRow(savedRow);
}

/**
 * Clears the standalone Advisor live-data chat history to start a fresh thread.
 */
export function clearCivitaiAdvisorChatMessages(): number {
  const info = db.prepare(`DELETE FROM civitai_advisor_chat_messages`).run();
  return info.changes;
}
