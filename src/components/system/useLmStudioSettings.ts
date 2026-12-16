import { useCallback, useState } from 'react';
import { api } from '../../api/client.ts';
import type { LmStudioStatus } from '../../shared/types.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';

/**
 * Manages Local LLM / Unified Agent connection config, model auto-follow state,
 * system/batch prompt templates, and status feedback messages.
 */
export function useLmStudioSettings() {
  const [lmStatus, setLmStatus] = useState<LmStudioStatus | null>(null);
  const [lmBaseUrl, setLmBaseUrl] = useState('http://localhost:1234/v1');
  const [lmSelectedModel, setLmSelectedModel] = useState('');
  const [lmFollowLoadedModel, setLmFollowLoadedModel] = useState(true);
  const [conversationSystemPrompt, setConversationSystemPrompt] = useState('');
  const [batchExpansionPrompt, setBatchExpansionPrompt] = useState('');
  const [isTestingLm, setIsTestingLm] = useState(false);
  const [guidingFeedback, setGuidingFeedback] = useState<string | null>(null);

  const flashFeedback = (msg: string, ms = 3000) => {
    setGuidingFeedback(msg);
    setTimeout(() => setGuidingFeedback(null), ms);
  };

  const hydrateFromStatus = useCallback((lmRes: LmStudioStatus) => {
    setLmStatus(lmRes);
    setLmBaseUrl(lmRes.baseUrl || 'http://localhost:1234/v1');
    setLmSelectedModel(lmRes.selectedModel || lmRes.availableModels[0] || '');
    setLmFollowLoadedModel(lmRes.followLoadedModel ?? true);
    setConversationSystemPrompt(lmRes.conversationSystemPrompt || '');
    setBatchExpansionPrompt(lmRes.batchExpansionPrompt || '');
  }, []);

  const handleToggleFollowLoadedModel = async (
    nextFollow: boolean,
    overrideSelectedModel?: string
  ) => {
    const modelToPersist =
      overrideSelectedModel !== undefined ? overrideSelectedModel.trim() : lmSelectedModel.trim();
    setLmFollowLoadedModel(nextFollow);
    if (overrideSelectedModel !== undefined) {
      setLmSelectedModel(overrideSelectedModel);
    }
    try {
      const updated = await api.updateLmStudioConfig({
        baseUrl: lmBaseUrl.trim() || undefined,
        selectedModel: modelToPersist || undefined,
        followLoadedModel: nextFollow,
      });
      setLmStatus(updated);
      setLmSelectedModel(updated.selectedModel || '');
      setLmFollowLoadedModel(updated.followLoadedModel ?? nextFollow);
      flashFeedback(
        nextFollow
          ? updated.loadedModels.length > 0
            ? `Auto-following loaded model: ${updated.selectedModel}`
            : 'Auto-follow enabled — Couchy will automatically use whichever model you load on the server.'
          : `Model pinned to ${updated.selectedModel || 'manual selection'}.`,
        4000
      );
    } catch (err: unknown) {
      setGuidingFeedback(`Failed to update model follow mode: ${getErrorMessage(err)}`);
    }
  };

  const handleTestLmStudio = async () => {
    setIsTestingLm(true);
    try {
      const updated = await api.updateLmStudioConfig({
        baseUrl: lmBaseUrl.trim(),
        selectedModel: lmSelectedModel.trim(),
        followLoadedModel: lmFollowLoadedModel,
      });
      setLmStatus(updated);
      setLmBaseUrl(updated.baseUrl);
      setLmSelectedModel(updated.selectedModel);
      setLmFollowLoadedModel(updated.followLoadedModel ?? lmFollowLoadedModel);
      flashFeedback(
        updated.online
          ? updated.loadedModels.length > 0
            ? `Local LLM online · Active: ${updated.selectedModel} (Loaded: ${updated.loadedModels.join(', ')})`
            : `Local LLM online · Active: ${updated.selectedModel} (${updated.availableModels.length} available on server)`
          : `Local LLM offline: ${updated.error || 'Connection refused at ' + updated.baseUrl}`,
        4000
      );
    } catch (err: unknown) {
      setGuidingFeedback(`Local LLM test failed: ${getErrorMessage(err)}`);
    } finally {
      setIsTestingLm(false);
    }
  };

  const handleSaveConversationPrompt = async () => {
    try {
      const updated = await api.updateLmStudioConfig({
        conversationSystemPrompt: conversationSystemPrompt.trim(),
      });
      setLmStatus(updated);
      setConversationSystemPrompt(updated.conversationSystemPrompt);
      flashFeedback('Agent System Prompt saved.');
    } catch (err: unknown) {
      setGuidingFeedback(`Error saving Agent prompt: ${getErrorMessage(err)}`);
    }
  };

  const handleResetConversationPrompt = async () => {
    try {
      const updated = await api.updateLmStudioConfig({
        conversationSystemPrompt: '',
      });
      setLmStatus(updated);
      setConversationSystemPrompt(updated.conversationSystemPrompt);
      flashFeedback('Agent System Prompt reset to default.');
    } catch (err: unknown) {
      setGuidingFeedback(`Error resetting Agent prompt: ${getErrorMessage(err)}`);
    }
  };

  const handleSaveBatchExpansionPrompt = async () => {
    try {
      const updated = await api.updateLmStudioConfig({
        batchExpansionPrompt: batchExpansionPrompt.trim(),
      });
      setLmStatus(updated);
      setBatchExpansionPrompt(updated.batchExpansionPrompt);
      flashFeedback('Batch Expansion Instructions saved.');
    } catch (err: unknown) {
      setGuidingFeedback(`Error saving batch expansion instructions: ${getErrorMessage(err)}`);
    }
  };

  const handleResetBatchExpansionPrompt = async () => {
    try {
      const updated = await api.updateLmStudioConfig({
        batchExpansionPrompt: '',
      });
      setLmStatus(updated);
      setBatchExpansionPrompt(updated.batchExpansionPrompt);
      flashFeedback('Batch Expansion Instructions reset to default.');
    } catch (err: unknown) {
      setGuidingFeedback(`Error resetting batch expansion instructions: ${getErrorMessage(err)}`);
    }
  };

  return {
    lmStatus,
    lmBaseUrl,
    setLmBaseUrl,
    lmSelectedModel,
    setLmSelectedModel,
    lmFollowLoadedModel,
    conversationSystemPrompt,
    setConversationSystemPrompt,
    batchExpansionPrompt,
    setBatchExpansionPrompt,
    isTestingLm,
    guidingFeedback,
    hydrateFromStatus,
    handleToggleFollowLoadedModel,
    handleTestLmStudio,
    handleSaveConversationPrompt,
    handleResetConversationPrompt,
    handleSaveBatchExpansionPrompt,
    handleResetBatchExpansionPrompt,
  };
}
