import { db } from '../../db.ts';
import { appConfig } from '../../config.ts';
import type {
  LmStudioGuidingTemplate,
  LmStudioLiveStatusSummary,
  LmStudioStatus,
} from '../../../shared/types.ts';
import {
  DEFAULT_CONVERSATION_SYSTEM_PROMPT,
  DEFAULT_BATCH_EXPANSION_PROMPT,
} from '../../../shared/agentPromptDefaults.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';

export { DEFAULT_CONVERSATION_SYSTEM_PROMPT, DEFAULT_BATCH_EXPANSION_PROMPT };

const LM_STATUS_CACHE_TTL_MS = 60_000;
const LM_PROVIDER_CACHE_TTL_MS = 15 * 60_000;
const lmStatusCache = new Map<string, { expiresAt: number; status: LmStudioStatus }>();
const lmStatusInFlight = new Map<string, Promise<LmStudioStatus>>();
const detectedProviderCache = new Map<
  string,
  { provider: NonNullable<LmStudioStatus['detectedProvider']>; expiresAt: number }
>();
let lastDefaultLmSummary: LmStudioLiveStatusSummary | null = null;

function buildLmStatusCacheKey(
  baseUrl: string,
  selectedModel: string,
  followLoadedModel: boolean
): string {
  return `${baseUrl}|${selectedModel}|${followLoadedModel ? '1' : '0'}`;
}

/** Clears cached Local LLM health probes (called after settings or template edits). */
export function invalidateLmStudioStatusCache(options?: { clearProvider?: boolean }): void {
  lmStatusCache.clear();
  if (options?.clearProvider) {
    detectedProviderCache.clear();
    lastDefaultLmSummary = null;
  }
}

function mapGuidingRow(row: any): LmStudioGuidingTemplate {
  return {
    id: row.id,
    name: row.name,
    systemPrompt: row.system_prompt,
    userPromptTemplate: row.user_prompt_template,
    isDefault: Boolean(row.is_default),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Lists all saved LM Studio Guiding Prompt Templates from SQLite.
 */
export function listLmStudioGuidingTemplates(): LmStudioGuidingTemplate[] {
  const rows = db
    .prepare('SELECT * FROM lm_studio_prompt_templates ORDER BY is_default DESC, id ASC')
    .all() as any[];
  return rows.map(mapGuidingRow);
}

/**
 * Creates or updates a saved LM Studio Guiding Prompt Template.
 */
export function saveLmStudioGuidingTemplate(payload: {
  id?: number;
  name: string;
  systemPrompt: string;
  userPromptTemplate: string;
  isDefault?: boolean;
}): { template: LmStudioGuidingTemplate; items: LmStudioGuidingTemplate[] } {
  if (!payload.name?.trim() || !payload.systemPrompt?.trim()) {
    throw new Error('Template name and system prompt are required.');
  }

  const tx = db.transaction(() => {
    if (payload.isDefault) {
      db.prepare('UPDATE lm_studio_prompt_templates SET is_default = 0').run();
    }
    if (payload.id) {
      db.prepare(
        `UPDATE lm_studio_prompt_templates
         SET name = ?, system_prompt = ?, user_prompt_template = ?,
             is_default = CASE WHEN ? = 1 THEN 1 ELSE is_default END,
             updated_at = datetime('now')
         WHERE id = ?`
      ).run(
        payload.name.trim(),
        payload.systemPrompt.trim(),
        (payload.userPromptTemplate || '').trim(),
        payload.isDefault ? 1 : 0,
        Number(payload.id)
      );
      return Number(payload.id);
    }

    const info = db
      .prepare(
        `INSERT INTO lm_studio_prompt_templates (name, system_prompt, user_prompt_template, is_default)
         VALUES (?, ?, ?, ?)`
      )
      .run(
        payload.name.trim(),
        payload.systemPrompt.trim(),
        (payload.userPromptTemplate || '').trim(),
        payload.isDefault ? 1 : 0
      );
    return Number(info.lastInsertRowid);
  });

  const savedId = tx();
  invalidateLmStudioStatusCache();
  const savedRow = db.prepare('SELECT * FROM lm_studio_prompt_templates WHERE id = ?').get(savedId);
  return {
    template: mapGuidingRow(savedRow),
    items: listLmStudioGuidingTemplates(),
  };
}

/**
 * Deletes a saved LM Studio Guiding Prompt Template, promoting the oldest remaining one to default if needed.
 */
export function deleteLmStudioGuidingTemplate(id: number): LmStudioGuidingTemplate[] {
  db.prepare('DELETE FROM lm_studio_prompt_templates WHERE id = ?').run(id);
  const def = db.prepare('SELECT id FROM lm_studio_prompt_templates WHERE is_default = 1').get();
  if (!def) {
    const first = db
      .prepare('SELECT id FROM lm_studio_prompt_templates ORDER BY id ASC LIMIT 1')
      .get() as { id: number } | undefined;
    if (first) {
      db.prepare('UPDATE lm_studio_prompt_templates SET is_default = 1 WHERE id = ?').run(first.id);
    }
  }
  invalidateLmStudioStatusCache();
  return listLmStudioGuidingTemplates();
}

/**
 * Retrieves current Local LLM settings from SQLite.
 */
export function getLmStudioSettings(): {
  baseUrl: string;
  selectedModel: string;
  followLoadedModel: boolean;
  systemPrompt: string;
  conversationSystemPrompt: string;
  batchExpansionPrompt: string;
} {
  const row = db.prepare('SELECT * FROM lm_studio_settings WHERE id = 1').get() as any;
  if (!row) {
    return {
      baseUrl: appConfig.lmStudioUrl,
      selectedModel: '',
      followLoadedModel: true,
      systemPrompt:
        'You are a creative photography director and Stable Diffusion / Flux prompt engineer.',
      conversationSystemPrompt: DEFAULT_CONVERSATION_SYSTEM_PROMPT,
      batchExpansionPrompt: DEFAULT_BATCH_EXPANSION_PROMPT,
    };
  }
  return {
    baseUrl: row.base_url || appConfig.lmStudioUrl,
    selectedModel: row.selected_model || '',
    followLoadedModel:
      row.follow_loaded_model !== undefined ? Boolean(row.follow_loaded_model) : true,
    systemPrompt: row.system_prompt || '',
    conversationSystemPrompt:
      row.conversation_system_prompt?.trim() || DEFAULT_CONVERSATION_SYSTEM_PROMPT,
    batchExpansionPrompt:
      row.batch_expansion_prompt?.trim() || DEFAULT_BATCH_EXPANSION_PROMPT,
  };
}

/**
 * Updates Local LLM settings in SQLite and mirrors the active endpoint onto `appConfig`.
 */
export function updateLmStudioSettings(payload: {
  baseUrl?: string;
  selectedModel?: string;
  followLoadedModel?: boolean;
  systemPrompt?: string;
  conversationSystemPrompt?: string;
  batchExpansionPrompt?: string;
}): {
  baseUrl: string;
  selectedModel: string;
  followLoadedModel: boolean;
  systemPrompt: string;
  conversationSystemPrompt: string;
  batchExpansionPrompt: string;
} {
  const current = getLmStudioSettings();
  const nextUrl = (payload.baseUrl ?? current.baseUrl).replace(/\/+$/, '');
  const nextModel = payload.selectedModel ?? current.selectedModel;
  const nextFollowLoaded =
    payload.followLoadedModel !== undefined
      ? Boolean(payload.followLoadedModel)
      : current.followLoadedModel;
  const nextPrompt = payload.systemPrompt ?? current.systemPrompt;
  const nextConversationPrompt =
    payload.conversationSystemPrompt !== undefined
      ? payload.conversationSystemPrompt.trim() || DEFAULT_CONVERSATION_SYSTEM_PROMPT
      : current.conversationSystemPrompt;
  const nextBatchExpansionPrompt =
    payload.batchExpansionPrompt !== undefined
      ? payload.batchExpansionPrompt.trim() || DEFAULT_BATCH_EXPANSION_PROMPT
      : current.batchExpansionPrompt;

  db.prepare(
    `UPDATE lm_studio_settings
     SET base_url = ?, selected_model = ?, follow_loaded_model = ?, system_prompt = ?, conversation_system_prompt = ?, batch_expansion_prompt = ?, updated_at = datetime('now')
     WHERE id = 1`
  ).run(
    nextUrl,
    nextModel,
    nextFollowLoaded ? 1 : 0,
    nextPrompt,
    nextConversationPrompt,
    nextBatchExpansionPrompt
  );

  appConfig.lmStudioUrl = nextUrl;
  invalidateLmStudioStatusCache({ clearProvider: nextUrl !== current.baseUrl });
  return {
    baseUrl: nextUrl,
    selectedModel: nextModel,
    followLoadedModel: nextFollowLoaded,
    systemPrompt: nextPrompt,
    conversationSystemPrompt: nextConversationPrompt,
    batchExpansionPrompt: nextBatchExpansionPrompt,
  };
}

/**
 * Builds request headers for the OpenAI-compatible Local LLM endpoint,
 * attaching `Authorization: Bearer <token>` when `LOCAL_LLM_API_KEY` is configured on the server.
 */
export function getLocalLlmHeaders(includeJsonContentType = false): Record<string, string> {
  const headers: Record<string, string> = {};
  if (includeJsonContentType) {
    headers['Content-Type'] = 'application/json';
  }
  if (appConfig.localLlmApiKey) {
    headers.Authorization = `Bearer ${appConfig.localLlmApiKey}`;
  }
  return headers;
}

export function resolveChatCompletionsUrl(rawBaseUrl: string): string {
  const baseUrl = rawBaseUrl.replace(/\/+$/, '');
  return baseUrl.endsWith('/v1') ? `${baseUrl}/chat/completions` : `${baseUrl}/v1/chat/completions`;
}

export interface LlmToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface LlmToolCall {
  id: string;
  name: string;
  argumentsJson: string;
}

export interface LlmChatMessage {
  role: string;
  content: unknown;
  tool_calls?: Array<{
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }>;
  tool_call_id?: string;
  name?: string;
}

function stripThinkTags(raw: string): string {
  return raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
}

function parseOpenAiToolCalls(rawToolCalls: unknown): LlmToolCall[] {
  if (!Array.isArray(rawToolCalls)) return [];
  const calls: LlmToolCall[] = [];
  for (let i = 0; i < rawToolCalls.length; i += 1) {
    const tc = rawToolCalls[i] as Record<string, any> | null;
    const fn = tc?.function;
    const name = typeof fn?.name === 'string' ? fn.name.trim() : '';
    if (!name) continue;
    const rawArgs = fn?.arguments;
    const argumentsJson =
      typeof rawArgs === 'string'
        ? rawArgs
        : rawArgs && typeof rawArgs === 'object'
        ? JSON.stringify(rawArgs)
        : '{}';
    calls.push({
      id: typeof tc?.id === 'string' && tc.id.trim() ? tc.id.trim() : `call_${i + 1}`,
      name,
      argumentsJson,
    });
  }
  return calls;
}

/**
 * Shared OpenAI-compatible `/v1/chat/completions` request helper with optional function-calling
 * tool definitions, timeout management, and `<think>...</think>` tag stripping.
 */
export async function postChatCompletionWithTools(params: {
  baseUrl: string;
  model: string;
  messages: LlmChatMessage[];
  temperature: number;
  maxTokens: number;
  timeoutMs: number;
  tools?: LlmToolDefinition[];
  toolChoice?: 'auto' | 'none';
}): Promise<{ content: string; modelUsed: string; toolCalls: LlmToolCall[] }> {
  const chatEndpoint = resolveChatCompletionsUrl(params.baseUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);

  try {
    const body: Record<string, unknown> = {
      model: params.model,
      messages: params.messages,
      temperature: params.temperature,
      max_tokens: params.maxTokens,
    };
    if (params.tools && params.tools.length > 0) {
      body.tools = params.tools;
      body.tool_choice = params.toolChoice ?? 'auto';
    }

    const res = await fetch(chatEndpoint, {
      method: 'POST',
      headers: getLocalLlmHeaders(true),
      signal: controller.signal,
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errText = await res.text();
      const err: any = new Error(`Local LLM returned HTTP ${res.status}: ${errText}`);
      err.httpStatus = res.status;
      err.errBody = errText;
      throw err;
    }

    const data = (await res.json()) as any;
    const message = data?.choices?.[0]?.message;
    const rawContent = typeof message?.content === 'string' ? message.content.trim() : '';
    const content = stripThinkTags(rawContent);
    const toolCalls = parseOpenAiToolCalls(message?.tool_calls);

    return {
      content,
      modelUsed: data?.model || params.model,
      toolCalls,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Shared OpenAI-compatible `/v1/chat/completions` request helper with timeout management
 * and `<think>...</think>` tag stripping.
 */
export async function postChatCompletion(params: {
  baseUrl: string;
  model: string;
  messages: Array<{ role: string; content: unknown }>;
  temperature: number;
  maxTokens: number;
  timeoutMs: number;
}): Promise<{ content: string; modelUsed: string }> {
  const result = await postChatCompletionWithTools(params);
  return {
    content: result.content,
    modelUsed: result.modelUsed,
  };
}

/**
 * Queries server-specific runtime endpoints to detect which chat/vision model(s)
 * are actively loaded in memory right now (LM Studio, Ollama, or OpenAI-compatible servers).
 */
async function probeLmStudioLoadedModels(rootUrl: string): Promise<string[] | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(`${rootUrl}/api/v0/models`, {
      headers: getLocalLlmHeaders(false),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const payload = (await res.json()) as {
      data?: Array<{ id?: string; state?: string; type?: string }>;
    };
    if (!Array.isArray(payload?.data)) return null;
    const loadedModels = payload.data
      .filter(
        (m) =>
          Boolean(m?.id) &&
          m?.state === 'loaded' &&
          String(m?.type || '').toLowerCase() !== 'embeddings'
      )
      .map((m) => String(m.id));
    return Array.from(new Set(loadedModels));
  } catch {
    return null;
  }
}

async function probeOllamaLoadedModels(rootUrl: string): Promise<string[] | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(`${rootUrl}/api/ps`, {
      headers: getLocalLlmHeaders(false),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return null;
    const payload = (await res.json()) as {
      models?: Array<{ name?: string; model?: string }>;
    };
    if (!Array.isArray(payload?.models)) return null;
    const loadedModels = payload.models
      .map((m) => (m?.model || m?.name || '').trim())
      .filter(Boolean);
    return Array.from(new Set(loadedModels));
  } catch {
    return null;
  }
}

/**
 * Detects which models are currently loaded in VRAM using the provider-specific endpoint,
 * caching the server type per rootUrl so non-matching endpoints aren't re-probed every cycle.
 */
async function detectLoadedServerModels(
  baseUrl: string,
  availableModels: string[],
  forceRefresh = false
): Promise<{
  loadedModels: string[];
  detectedProvider: NonNullable<LmStudioStatus['detectedProvider']>;
}> {
  const rootUrl = baseUrl.replace(/\/v1\/?$/, '');
  const now = Date.now();
  const cachedProvider = !forceRefresh ? detectedProviderCache.get(rootUrl) : undefined;

  if (cachedProvider && cachedProvider.expiresAt > now) {
    if (cachedProvider.provider === 'lmstudio') {
      const loaded = await probeLmStudioLoadedModels(rootUrl);
      if (loaded !== null) return { loadedModels: loaded, detectedProvider: 'lmstudio' };
    } else if (cachedProvider.provider === 'ollama') {
      const loaded = await probeOllamaLoadedModels(rootUrl);
      if (loaded !== null) return { loadedModels: loaded, detectedProvider: 'ollama' };
    } else {
      return {
        loadedModels: availableModels.length === 1 ? [availableModels[0]] : [],
        detectedProvider: availableModels.length === 1 ? 'openai_single' : 'openai_multi',
      };
    }
  }

  // 1. Try LM Studio native /api/v0/models
  const lmLoaded = await probeLmStudioLoadedModels(rootUrl);
  if (lmLoaded !== null) {
    detectedProviderCache.set(rootUrl, {
      provider: 'lmstudio',
      expiresAt: now + LM_PROVIDER_CACHE_TTL_MS,
    });
    return { loadedModels: lmLoaded, detectedProvider: 'lmstudio' };
  }

  // 2. Try Ollama native /api/ps
  const ollamaLoaded = await probeOllamaLoadedModels(rootUrl);
  if (ollamaLoaded !== null) {
    detectedProviderCache.set(rootUrl, {
      provider: 'ollama',
      expiresAt: now + LM_PROVIDER_CACHE_TTL_MS,
    });
    return { loadedModels: ollamaLoaded, detectedProvider: 'ollama' };
  }

  const fallbackProvider: NonNullable<LmStudioStatus['detectedProvider']> =
    availableModels.length === 1 ? 'openai_single' : 'openai_multi';
  detectedProviderCache.set(rootUrl, {
    provider: fallbackProvider,
    expiresAt: now + LM_PROVIDER_CACHE_TTL_MS,
  });
  return {
    loadedModels: availableModels.length === 1 ? [availableModels[0]] : [],
    detectedProvider: fallbackProvider,
  };
}

/**
 * Returns the latest cached Local LLM summary immediately without blocking the caller,
 * triggering at most one background refresh every 60s when a client checks live status.
 */
export function getCachedLmStudioStatusSummary(): LmStudioLiveStatusSummary | null {
  const settings = getLmStudioSettings();
  const baseUrl = settings.baseUrl.replace(/\/+$/, '');
  const cacheKey = buildLmStatusCacheKey(baseUrl, settings.selectedModel, settings.followLoadedModel);
  const cached = lmStatusCache.get(cacheKey);
  const now = Date.now();

  if ((!cached || cached.expiresAt <= now) && !lmStatusInFlight.has(cacheKey)) {
    void checkLmStudioStatus().catch(() => {});
  }

  if (cached) {
    return {
      online: cached.status.online,
      selectedModel: cached.status.selectedModel || '',
      baseUrl: cached.status.baseUrl || baseUrl,
    };
  }

  if (lastDefaultLmSummary && lastDefaultLmSummary.baseUrl === baseUrl) {
    return lastDefaultLmSummary;
  }

  return null;
}

/**
 * Checks connectivity to Local LLM (/v1/models), detects currently loaded models,
 * resolves the active model (auto-following loaded models unless manually pinned),
 * and returns guiding templates. Coalesces concurrent requests and caches results for 60s
 * so all browser tabs share a single backend check per minute.
 */
export async function checkLmStudioStatus(
  customBaseUrl?: string,
  options?: { forceRefresh?: boolean }
): Promise<LmStudioStatus> {
  const settings = getLmStudioSettings();
  const baseUrl = (customBaseUrl || settings.baseUrl).replace(/\/+$/, '');
  const forceRefresh = Boolean(options?.forceRefresh);
  const cacheKey = buildLmStatusCacheKey(baseUrl, settings.selectedModel, settings.followLoadedModel);
  const isDefaultUrl = !customBaseUrl || baseUrl === settings.baseUrl.replace(/\/+$/, '');

  if (!forceRefresh) {
    const cached = lmStatusCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.status;
    }
    const existing = lmStatusInFlight.get(cacheKey);
    if (existing) {
      return existing;
    }
  }

  const probePromise = runLmStudioStatusProbe(baseUrl, customBaseUrl, settings, forceRefresh)
    .then((status) => {
      const expiresAt = Date.now() + LM_STATUS_CACHE_TTL_MS;
      lmStatusCache.set(cacheKey, { expiresAt, status });
      const resolvedKey = buildLmStatusCacheKey(
        baseUrl,
        status.selectedModel,
        status.followLoadedModel
      );
      if (resolvedKey !== cacheKey) {
        lmStatusCache.set(resolvedKey, { expiresAt, status });
      }
      if (isDefaultUrl) {
        lastDefaultLmSummary = {
          online: status.online,
          selectedModel: status.selectedModel || '',
          baseUrl: status.baseUrl || baseUrl,
        };
      }
      return status;
    })
    .finally(() => {
      if (lmStatusInFlight.get(cacheKey) === probePromise) {
        lmStatusInFlight.delete(cacheKey);
      }
    });

  if (!forceRefresh) {
    lmStatusInFlight.set(cacheKey, probePromise);
  }
  return probePromise;
}

async function runLmStudioStatusProbe(
  baseUrl: string,
  customBaseUrl: string | undefined,
  settings: ReturnType<typeof getLmStudioSettings>,
  forceRefresh: boolean
): Promise<LmStudioStatus> {
  const guidingTemplates = listLmStudioGuidingTemplates();
  const modelsEndpoint = baseUrl.endsWith('/v1') ? `${baseUrl}/models` : `${baseUrl}/v1/models`;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const res = await fetch(modelsEndpoint, {
      headers: getLocalLlmHeaders(false),
      signal: controller.signal,
    });
    clearTimeout(timer);

    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${modelsEndpoint}`);
    }

    const data = (await res.json()) as { data?: { id: string }[] };
    const availableModels = Array.isArray(data?.data)
      ? data.data.map((m) => m.id).filter(Boolean)
      : [];

    const { loadedModels, detectedProvider } = await detectLoadedServerModels(
      baseUrl,
      availableModels,
      forceRefresh
    );

    const savedIsAvailable =
      Boolean(settings.selectedModel) && availableModels.includes(settings.selectedModel);
    const savedIsLoaded =
      Boolean(settings.selectedModel) && loadedModels.includes(settings.selectedModel);

    let selectedModel: string;
    if (settings.followLoadedModel && loadedModels.length > 0) {
      selectedModel = savedIsLoaded ? settings.selectedModel : loadedModels[0];
    } else if (savedIsAvailable) {
      selectedModel = settings.selectedModel;
    } else if (loadedModels.length > 0) {
      selectedModel = loadedModels[0];
    } else {
      selectedModel = availableModels[0] || settings.selectedModel || 'local-model';
    }

    const isDefaultUrl = !customBaseUrl || baseUrl === settings.baseUrl.replace(/\/+$/, '');
    if (
      isDefaultUrl &&
      selectedModel !== settings.selectedModel &&
      (loadedModels.length > 0 || availableModels.length > 0)
    ) {
      updateLmStudioSettings({ baseUrl, selectedModel });
    }

    return {
      online: true,
      baseUrl,
      selectedModel,
      followLoadedModel: settings.followLoadedModel,
      loadedModels,
      detectedProvider,
      systemPrompt: settings.systemPrompt,
      conversationSystemPrompt: settings.conversationSystemPrompt,
      defaultConversationSystemPrompt: DEFAULT_CONVERSATION_SYSTEM_PROMPT,
      batchExpansionPrompt: settings.batchExpansionPrompt,
      defaultBatchExpansionPrompt: DEFAULT_BATCH_EXPANSION_PROMPT,
      availableModels,
      guidingTemplates,
      apiKeyConfigured: Boolean(appConfig.localLlmApiKey),
      error: null,
    };
  } catch (err: unknown) {
    return {
      online: false,
      baseUrl,
      selectedModel: settings.selectedModel,
      followLoadedModel: settings.followLoadedModel,
      loadedModels: [],
      systemPrompt: settings.systemPrompt,
      conversationSystemPrompt: settings.conversationSystemPrompt,
      defaultConversationSystemPrompt: DEFAULT_CONVERSATION_SYSTEM_PROMPT,
      batchExpansionPrompt: settings.batchExpansionPrompt,
      defaultBatchExpansionPrompt: DEFAULT_BATCH_EXPANSION_PROMPT,
      availableModels: [],
      guidingTemplates,
      apiKeyConfigured: Boolean(appConfig.localLlmApiKey),
      error: getErrorMessage(err, 'Local LLM server unreachable at ') + baseUrl,
    };
  }
}

/**
 * Heuristic check for whether a model identifier is likely a Vision-Language Model (VLM).
 */
export function isLikelyVisionModelId(modelId: string): boolean {
  return /(?:\b|_|-)(?:vl|vlm|vision|llava|joycaption|pixtral|minicpm|moondream|florence|internvl|molmo|bakllava|cogvlm|idefics|paligemma|gemma-?[34]|gemma4|supergemma|qwen[\w.-]*vl|smolvlm|ovis|glm-?4v|llama-?4|omni)(?:\b|_|-)/i.test(
    modelId
  );
}

/**
 * Checks LM Studio's `/api/v0/models` metadata alongside model ID heuristics
 * to detect Vision-capable models even when their name doesn't contain "-vl".
 */
export async function checkLmStudioVisionSupport(
  baseUrl: string,
  modelId: string
): Promise<boolean> {
  if (isLikelyVisionModelId(modelId)) return true;
  try {
    const rootUrl = baseUrl.replace(/\/v1\/?$/, '');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    const res = await fetch(`${rootUrl}/api/v0/models`, {
      headers: getLocalLlmHeaders(false),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return false;
    const payload = (await res.json()) as { data?: Array<Record<string, any>> };
    const matched = payload?.data?.find((m) => m?.id === modelId);
    if (!matched) return false;
    return (
      matched.type === 'vlm' ||
      Boolean(matched.vision) ||
      Boolean(matched.capabilities?.vision)
    );
  } catch {
    return false;
  }
}
