import { appConfig } from '../../config.ts';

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
