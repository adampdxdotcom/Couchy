import { useSyncExternalStore } from 'react';
import { api } from '../../../api/client.ts';
import type {
  CivitaiAdvisorChatTurn,
  CivitaiAnalyticsBriefLlmInfo,
} from '../../../shared/civitaiAnalyticsBriefTypes.ts';
import type { CivitaiDigestWindowDays } from '../../../shared/civitaiAnalyticsDigestTypes.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';

export interface CivitaiAdvisorChatStoreState {
  llm: CivitaiAnalyticsBriefLlmInfo | null;
  turns: CivitaiAdvisorChatTurn[];
  draft: string;
  isAsking: boolean;
  pendingQuestion: string | null;
  isClearing: boolean;
  /** True when the server reports an active chat call started before a page reload. */
  serverInFlightActive: boolean;
  error: string | null;
}

let state: CivitaiAdvisorChatStoreState = {
  llm: null,
  turns: [],
  draft: '',
  isAsking: false,
  pendingQuestion: null,
  isClearing: false,
  serverInFlightActive: false,
  error: null,
};

let localAskInFlight = false;
let mutationVersion = 0;

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function setState(
  updater: (prev: CivitaiAdvisorChatStoreState) => CivitaiAdvisorChatStoreState
): void {
  state = updater(state);
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): CivitaiAdvisorChatStoreState {
  return state;
}

function getBrowserTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/**
 * Subscribes a React component to the standalone live-data Advisor chat store
 * so in-flight questions, replies, and draft input survive tab switches.
 */
export function useCivitaiAdvisorChatStore(): CivitaiAdvisorChatStoreState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function setAdvisorChatDraft(value: string): void {
  setState((prev) => ({ ...prev, draft: value }));
}

/**
 * Loads persisted live-data chat history and live Local LLM readiness.
 */
export async function loadCivitaiAdvisorChat(): Promise<void> {
  const versionAtStart = mutationVersion;
  try {
    const res = await api.listCivitaiAdvisorChat(60);
    setState((prev) => {
      const serverPending = res.inFlight?.pendingQuestion ?? null;
      const serverInFlightActive = !localAskInFlight && Boolean(serverPending);

      if (mutationVersion !== versionAtStart) {
        return { ...prev, llm: res.llm, serverInFlightActive };
      }

      return {
        ...prev,
        llm: res.llm,
        turns: res.items,
        isAsking: localAskInFlight || Boolean(serverPending),
        pendingQuestion: localAskInFlight ? prev.pendingQuestion : serverPending,
        serverInFlightActive,
      };
    });
  } catch (err: unknown) {
    setState((prev) => ({
      ...prev,
      error: getErrorMessage(err, 'Failed to load Advisor chat history.'),
    }));
  }
}

/**
 * Sends a question directly against live local SQLite telemetry outside component mount lifecycle.
 */
export async function askCivitaiAdvisorChat(params: {
  question: string;
  windowDays: CivitaiDigestWindowDays;
  modelIdFilter: string;
}): Promise<void> {
  const trimmed = params.question.trim();
  if (!trimmed || localAskInFlight || state.isAsking) return;

  localAskInFlight = true;
  setState((prev) => ({
    ...prev,
    isAsking: true,
    pendingQuestion: trimmed,
    draft: prev.draft.trim() === trimmed ? '' : prev.draft,
    error: null,
  }));

  try {
    const res = await api.askCivitaiAdvisorChat({
      question: trimmed,
      days: params.windowDays,
      modelId: params.modelIdFilter || null,
      timeZone: getBrowserTimeZone(),
    });
    mutationVersion += 1;
    setState((prev) => ({
      ...prev,
      turns: [...prev.turns.filter((t) => t.id !== res.turn.id), res.turn],
      error: null,
    }));
  } catch (err: unknown) {
    setState((prev) => ({
      ...prev,
      draft: prev.draft || trimmed,
      error: getErrorMessage(err, 'Live Advisor chat request failed.'),
    }));
  } finally {
    localAskInFlight = false;
    setState((prev) => ({
      ...prev,
      isAsking: false,
      pendingQuestion: null,
      serverInFlightActive: false,
    }));
  }
}

/**
 * Clears the persisted live-data chat history to begin a fresh conversation.
 */
export async function clearCivitaiAdvisorChat(): Promise<void> {
  if (state.isClearing || localAskInFlight) return;
  setState((prev) => ({ ...prev, isClearing: true, error: null }));
  try {
    await api.clearCivitaiAdvisorChat();
    mutationVersion += 1;
    setState((prev) => ({
      ...prev,
      turns: [],
      error: null,
    }));
  } catch (err: unknown) {
    setState((prev) => ({
      ...prev,
      error: getErrorMessage(err, 'Failed to clear Advisor chat history.'),
    }));
  } finally {
    setState((prev) => ({ ...prev, isClearing: false }));
  }
}
