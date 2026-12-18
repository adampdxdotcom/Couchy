import crypto from 'node:crypto';
import { db } from '../../db.ts';
import {
  checkLmStudioStatus,
  getLmStudioSettings,
  postChatCompletion,
} from '../llm/llmClientService.ts';
import type {
  CivitaiAnalyticsBriefContent,
  CivitaiAnalyticsBriefFocus,
  CivitaiAnalyticsBriefFollowup,
  CivitaiAnalyticsBriefInFlightState,
  CivitaiAnalyticsBriefListResponse,
  CivitaiAnalyticsBriefLlmInfo,
  CivitaiAnalyticsBriefRecord,
} from '../../../shared/civitaiAnalyticsBriefTypes.ts';
import type { CivitaiDigestWindowDays } from '../../../shared/civitaiAnalyticsDigestTypes.ts';
import {
  buildCivitaiAnalyticsDigest,
  normalizeDigestWindowDays,
} from './civitaiAnalyticsDigestService.ts';
import {
  buildBriefPromptMessages,
  buildCompactDigestForLlm,
  buildFollowupPromptMessages,
  parseBriefLlmOutput,
} from './civitaiAnalyticsBriefPrompt.ts';

const VALID_FOCUSES = new Set<CivitaiAnalyticsBriefFocus>([
  'overall',
  'models',
  'posts',
  'monetization',
]);
const BRIEF_TIMEOUT_MS = 120_000;
const FOLLOWUP_TIMEOUT_MS = 90_000;
const MAX_FOLLOWUPS_PER_BRIEF = 10;

// In-memory tracker for active Local LLM brief/follow-up runs (survives page reloads & tab switches)
let activeBriefGeneration: { token: string; customQuestion: string | null } | null = null;
const activeBriefFollowups = new Map<number, { token: string; question: string }>();

function getBriefInFlightState(): CivitaiAnalyticsBriefInFlightState {
  const firstFollowup = activeBriefFollowups.entries().next().value as
    | [number, { token: string; question: string }]
    | undefined;
  return {
    generating: activeBriefGeneration !== null,
    customQuestion: activeBriefGeneration?.customQuestion ?? null,
    pendingFollowup: firstFollowup
      ? { briefId: firstFollowup[0], question: firstFollowup[1].question }
      : null,
  };
}

export class CivitaiAnalyticsBriefError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = 'CivitaiAnalyticsBriefError';
    this.status = status;
  }
}

export interface BriefServiceDeps {
  statusFn?: () => Promise<CivitaiAnalyticsBriefLlmInfo>;
  chatCompletionFn?: typeof postChatCompletion;
  nowIso?: string;
}

export function normalizeBriefFocus(raw: unknown): CivitaiAnalyticsBriefFocus {
  const s = String(raw || 'overall').toLowerCase().trim() as CivitaiAnalyticsBriefFocus;
  return VALID_FOCUSES.has(s) ? s : 'overall';
}

async function resolveDefaultLlmInfo(): Promise<CivitaiAnalyticsBriefLlmInfo> {
  const status = await checkLmStudioStatus();
  return {
    online: status.online,
    selectedModel: status.selectedModel || '',
    baseUrl: status.baseUrl || getLmStudioSettings().baseUrl,
    error: status.error || null,
  };
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function mapBriefRow(row: any): CivitaiAnalyticsBriefRecord {
  return {
    id: Number(row.id),
    createdAt: String(row.created_at),
    windowDays: normalizeDigestWindowDays(row.window_days),
    modelIdFilter: row.model_id_filter ?? null,
    modelNameFilter: row.model_name_filter ?? null,
    focus: normalizeBriefFocus(row.focus),
    customQuestion: row.custom_question ?? null,
    llmModel: String(row.llm_model || 'local-model'),
    durationMs: Number(row.duration_ms || 0),
    brief: safeParseJson<CivitaiAnalyticsBriefContent>(row.brief_json, {
      headline: 'Performance Brief',
      summary: '',
      findings: [],
      recommendations: [],
      caveats: [],
    }),
    followups: safeParseJson<CivitaiAnalyticsBriefFollowup[]>(row.followups_json, []),
  };
}

/**
 * Lists saved Local LLM performance briefs alongside live Local LLM readiness.
 */
export async function listCivitaiAnalyticsBriefs(
  options?: { limit?: number; deps?: BriefServiceDeps }
): Promise<CivitaiAnalyticsBriefListResponse> {
  const limit = Math.min(30, Math.max(1, Number(options?.limit) || 15));
  const llm = await (options?.deps?.statusFn ?? resolveDefaultLlmInfo)();

  const rows = db
    .prepare(
      `SELECT id, created_at, window_days, model_id_filter, model_name_filter,
              focus, custom_question, llm_model, brief_json, followups_json, duration_ms
       FROM civitai_analytics_briefs
       ORDER BY id DESC
       LIMIT ?`
    )
    .all(limit) as any[];

  return {
    llm,
    items: rows.map(mapBriefRow),
    inFlight: getBriefInFlightState(),
  };
}

/**
 * Generates an on-demand grounded performance brief from the local SQLite analytics digest
 * using the configured Local LLM, persists it, and returns the saved brief record.
 */
export async function generateCivitaiAnalyticsBrief(params?: {
  windowDays?: number;
  modelIdFilter?: string | null;
  focus?: string;
  customQuestion?: string | null;
  deps?: BriefServiceDeps;
}): Promise<CivitaiAnalyticsBriefRecord> {
  const windowDays: CivitaiDigestWindowDays = normalizeDigestWindowDays(params?.windowDays ?? 30);
  const modelIdFilter = params?.modelIdFilter?.trim() || null;
  const focus = normalizeBriefFocus(params?.focus);
  const customQuestion = params?.customQuestion?.trim().slice(0, 400) || null;

  const llmInfo = await (params?.deps?.statusFn ?? resolveDefaultLlmInfo)();
  if (!llmInfo.online) {
    throw new CivitaiAnalyticsBriefError(
      llmInfo.error || 'Local LLM server is offline. Start LM Studio or Ollama and verify Settings.',
      503
    );
  }
  const model = llmInfo.selectedModel || 'local-model';

  const digest = buildCivitaiAnalyticsDigest({
    windowDays,
    modelIdFilter,
    nowIso: params?.deps?.nowIso,
  });

  const modelNameFilter =
    modelIdFilter ? (digest.models.find((m) => m.civitaiModelId === modelIdFilter)?.name ?? `Model #${modelIdFilter}`) : null;

  const messages = buildBriefPromptMessages({ digest, focus, customQuestion });
  const compactDigestJson = JSON.stringify(buildCompactDigestForLlm(digest));
  const chatFn = params?.deps?.chatCompletionFn ?? postChatCompletion;

  const startedAt = Date.now();
  const runToken = crypto.randomUUID();
  activeBriefGeneration = { token: runToken, customQuestion };
  let completion: Awaited<ReturnType<typeof postChatCompletion>>;
  try {
    completion = await chatFn({
      baseUrl: llmInfo.baseUrl,
      model,
      messages,
      temperature: 0.25,
      maxTokens: 1600,
      timeoutMs: BRIEF_TIMEOUT_MS,
    });
  } finally {
    if (activeBriefGeneration?.token === runToken) {
      activeBriefGeneration = null;
    }
  }
  const durationMs = Math.max(1, Date.now() - startedAt);

  if (!completion.content.trim()) {
    throw new CivitaiAnalyticsBriefError('Local LLM returned an empty response.', 502);
  }

  const brief = parseBriefLlmOutput(completion.content);
  const createdAt = params?.deps?.nowIso ?? new Date().toISOString();

  const info = db
    .prepare(
      `INSERT INTO civitai_analytics_briefs
         (created_at, window_days, model_id_filter, model_name_filter, focus, custom_question,
          llm_model, digest_json, brief_json, followups_json, duration_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?)`
    )
    .run(
      createdAt,
      windowDays,
      modelIdFilter,
      modelNameFilter,
      focus,
      customQuestion,
      completion.modelUsed || model,
      compactDigestJson,
      JSON.stringify(brief),
      durationMs
    );

  const savedRow = db
    .prepare(
      `SELECT id, created_at, window_days, model_id_filter, model_name_filter,
              focus, custom_question, llm_model, brief_json, followups_json, duration_ms
       FROM civitai_analytics_briefs
       WHERE id = ?`
    )
    .get(Number(info.lastInsertRowid));

  return mapBriefRow(savedRow);
}

/**
 * Asks a scoped follow-up question against a saved brief's frozen analytics digest.
 */
export async function askCivitaiAnalyticsBriefFollowup(params: {
  briefId: number;
  question: string;
  deps?: BriefServiceDeps;
}): Promise<CivitaiAnalyticsBriefRecord> {
  const briefId = Number(params.briefId);
  if (!Number.isInteger(briefId) || briefId <= 0) {
    throw new CivitaiAnalyticsBriefError('Invalid brief ID.', 400);
  }
  const question = String(params.question || '').trim().slice(0, 600);
  if (!question) {
    throw new CivitaiAnalyticsBriefError('Please enter a follow-up question.', 400);
  }

  const row = db
    .prepare(
      `SELECT id, created_at, window_days, model_id_filter, model_name_filter,
              focus, custom_question, llm_model, digest_json, brief_json, followups_json, duration_ms
       FROM civitai_analytics_briefs
       WHERE id = ?`
    )
    .get(briefId) as any;

  if (!row) {
    throw new CivitaiAnalyticsBriefError('Saved brief not found.', 404);
  }

  const existing = mapBriefRow(row);
  if (existing.followups.length >= MAX_FOLLOWUPS_PER_BRIEF) {
    throw new CivitaiAnalyticsBriefError(
      `This brief has reached the ${MAX_FOLLOWUPS_PER_BRIEF}-question follow-up limit. Run a fresh analysis for new data.`,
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

  const messages = buildFollowupPromptMessages({
    compactDigestJson: String(row.digest_json || '{}'),
    brief: existing.brief,
    priorFollowups: existing.followups,
    question,
  });

  const chatFn = params.deps?.chatCompletionFn ?? postChatCompletion;
  const followupToken = crypto.randomUUID();
  activeBriefFollowups.set(briefId, { token: followupToken, question });
  let completion: Awaited<ReturnType<typeof postChatCompletion>>;
  try {
    completion = await chatFn({
      baseUrl: llmInfo.baseUrl,
      model,
      messages,
      temperature: 0.25,
      maxTokens: 900,
      timeoutMs: FOLLOWUP_TIMEOUT_MS,
    });
  } finally {
    if (activeBriefFollowups.get(briefId)?.token === followupToken) {
      activeBriefFollowups.delete(briefId);
    }
  }

  const answer = completion.content.trim();
  if (!answer) {
    throw new CivitaiAnalyticsBriefError('Local LLM returned an empty follow-up answer.', 502);
  }

  const nextFollowups: CivitaiAnalyticsBriefFollowup[] = [
    ...existing.followups,
    {
      id: crypto.randomUUID(),
      question,
      answer,
      createdAt: params.deps?.nowIso ?? new Date().toISOString(),
      llmModel: completion.modelUsed || model,
    },
  ];

  db.prepare(`UPDATE civitai_analytics_briefs SET followups_json = ? WHERE id = ?`).run(
    JSON.stringify(nextFollowups),
    briefId
  );

  return { ...existing, followups: nextFollowups };
}

/**
 * Deletes a saved performance brief by ID.
 */
export function deleteCivitaiAnalyticsBrief(briefId: number): boolean {
  const id = Number(briefId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new CivitaiAnalyticsBriefError('Invalid brief ID.', 400);
  }
  const info = db.prepare(`DELETE FROM civitai_analytics_briefs WHERE id = ?`).run(id);
  return info.changes > 0;
}
