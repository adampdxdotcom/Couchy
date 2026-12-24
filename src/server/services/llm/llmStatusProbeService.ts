import { appConfig } from '../../config.ts';
import type { LmStudioLiveStatusSummary, LmStudioStatus } from '../../../shared/types.ts';
import {
  DEFAULT_CONVERSATION_SYSTEM_PROMPT,
  DEFAULT_BATCH_EXPANSION_PROMPT,
} from '../../../shared/agentPromptDefaults.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';
import { getLocalLlmHeaders } from './llmHttpTransport.ts';
import {
  LM_PROVIDER_CACHE_TTL_MS,
  LM_STATUS_CACHE_TTL_MS,
  buildLmStatusCacheKey,
  detectedProviderCache,
  getLastDefaultLmSummary,
  lmStatusCache,
  lmStatusInFlight,
  setLastDefaultLmSummary,
} from './llmStatusCache.ts';
import {
  getLmStudioSettings,
  listLmStudioGuidingTemplates,
  updateLmStudioSettings,
} from './llmSettingsService.ts';

/**
 * Queries LM Studio's `/api/v0/models` endpoint for actively loaded non-embedding models.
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

  const lastSummary = getLastDefaultLmSummary();
  if (lastSummary && lastSummary.baseUrl === baseUrl) {
    return lastSummary;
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
        setLastDefaultLmSummary({
          online: status.online,
          selectedModel: status.selectedModel || '',
          baseUrl: status.baseUrl || baseUrl,
        });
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
