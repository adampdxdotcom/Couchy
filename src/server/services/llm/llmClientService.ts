/**
 * Public facade for Local LLM settings, guiding templates, HTTP chat completions,
 * vision detection, and cached connectivity probes.
 */
export {
  DEFAULT_CONVERSATION_SYSTEM_PROMPT,
  DEFAULT_BATCH_EXPANSION_PROMPT,
} from '../../../shared/agentPromptDefaults.ts';
export { invalidateLmStudioStatusCache } from './llmStatusCache.ts';
export {
  listLmStudioGuidingTemplates,
  saveLmStudioGuidingTemplate,
  deleteLmStudioGuidingTemplate,
  getLmStudioSettings,
  updateLmStudioSettings,
} from './llmSettingsService.ts';
export {
  type LlmToolDefinition,
  type LlmToolCall,
  type LlmChatMessage,
  getLocalLlmHeaders,
  resolveChatCompletionsUrl,
  postChatCompletionWithTools,
  postChatCompletion,
  isLikelyVisionModelId,
  checkLmStudioVisionSupport,
} from './llmHttpTransport.ts';
export {
  getCachedLmStudioStatusSummary,
  checkLmStudioStatus,
} from './llmStatusProbeService.ts';
