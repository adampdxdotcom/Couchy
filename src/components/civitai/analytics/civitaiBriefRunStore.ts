import { useSyncExternalStore } from 'react';
import { api } from '../../../api/client.ts';
import type {
  CivitaiAnalyticsBriefFocus,
  CivitaiAnalyticsBriefLlmInfo,
  CivitaiAnalyticsBriefRecord,
} from '../../../shared/civitaiAnalyticsBriefTypes.ts';
import type { CivitaiDigestWindowDays } from '../../../shared/civitaiAnalyticsDigestTypes.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';

export interface CivitaiBriefStoreState {
  llm: CivitaiAnalyticsBriefLlmInfo | null;
  briefs: CivitaiAnalyticsBriefRecord[];
  selectedId: number | null;
  focus: CivitaiAnalyticsBriefFocus;
  customQuestion: string;
  followupDraftByBriefId: Record<number, string>;
  isGenerating: boolean;
  pendingGenerateQuestion: string | null;
  isAskingFollowup: boolean;
  pendingFollowup: { briefId: number; question: string } | null;
  /** True when the server reports an active run that did not originate from this mounted tab (e.g. after F5 reload). */
  serverInFlightActive: boolean;
  error: string | null;
}

let state: CivitaiBriefStoreState = {
  llm: null,
  briefs: [],
  selectedId: null,
  focus: 'overall',
  customQuestion: '',
  followupDraftByBriefId: {},
  isGenerating: false,
  pendingGenerateQuestion: null,
  isAskingFollowup: false,
  pendingFollowup: null,
  serverInFlightActive: false,
  error: null,
};

let localGenerateInFlight = false;
let localFollowupInFlight = false;
let mutationVersion = 0;

const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function setState(updater: (prev: CivitaiBriefStoreState) => CivitaiBriefStoreState): void {
  state = updater(state);
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): CivitaiBriefStoreState {
  return state;
}

/**
 * Subscribes a React component to the module-level Civitai Insights LLM brief store
 * so in-flight questions, responses, selected brief, and drafts survive navigation.
 */
export function useCivitaiBriefStore(): CivitaiBriefStoreState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function setSelectedBriefId(id: number | null): void {
  setState((prev) => ({ ...prev, selectedId: id }));
}

export function setBriefFocus(focus: CivitaiAnalyticsBriefFocus): void {
  setState((prev) => ({ ...prev, focus }));
}

export function setCustomQuestionDraft(value: string): void {
  setState((prev) => ({ ...prev, customQuestion: value }));
}

export function setFollowupDraft(briefId: number, value: string): void {
  setState((prev) => ({
    ...prev,
    followupDraftByBriefId: {
      ...prev.followupDraftByBriefId,
      [briefId]: value,
    },
  }));
}

/**
 * Loads saved briefs, LLM status, and any backend in-flight generation/follow-up state
 * without clobbering newer client-side mutations or active in-flight indicators.
 */
export async function loadCivitaiBriefs(): Promise<void> {
  const versionAtStart = mutationVersion;
  try {
    const res = await api.listCivitaiAnalyticsBriefs(15);
    setState((prev) => {
      const serverGenerating = Boolean(res.inFlight?.generating);
      const serverPendingFollowup = res.inFlight?.pendingFollowup ?? null;
      const serverInFlightActive =
        (!localGenerateInFlight && serverGenerating) ||
        (!localFollowupInFlight && Boolean(serverPendingFollowup));

      // If a mutation happened while GET /briefs was in flight, avoid overwriting fresher brief data
      if (mutationVersion !== versionAtStart) {
        return {
          ...prev,
          llm: res.llm,
          serverInFlightActive,
        };
      }

      const nextSelectedId =
        prev.selectedId && res.items.some((b) => b.id === prev.selectedId)
          ? prev.selectedId
          : serverPendingFollowup && res.items.some((b) => b.id === serverPendingFollowup.briefId)
          ? serverPendingFollowup.briefId
          : res.items[0]?.id ?? null;

      return {
        ...prev,
        llm: res.llm,
        briefs: res.items,
        selectedId: nextSelectedId,
        isGenerating: localGenerateInFlight || serverGenerating,
        pendingGenerateQuestion: localGenerateInFlight
          ? prev.pendingGenerateQuestion
          : serverGenerating
          ? res.inFlight?.customQuestion ?? null
          : null,
        isAskingFollowup: localFollowupInFlight || Boolean(serverPendingFollowup),
        pendingFollowup: localFollowupInFlight ? prev.pendingFollowup : serverPendingFollowup,
        serverInFlightActive,
      };
    });
  } catch (err: unknown) {
    setState((prev) => ({
      ...prev,
      error: getErrorMessage(err, 'Failed to load AI performance briefs.'),
    }));
  }
}

function getBrowserTimeZone(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || null;
  } catch {
    return null;
  }
}

/**
 * Generates a new Local LLM performance brief outside component unmount lifecycle.
 */
export async function generateCivitaiBrief(params: {
  windowDays: CivitaiDigestWindowDays;
  modelIdFilter: string;
}): Promise<void> {
  if (localGenerateInFlight || state.isGenerating) return;
  const trimmedQuestion = state.customQuestion.trim();
  const focus = state.focus;

  localGenerateInFlight = true;
  setState((prev) => ({
    ...prev,
    isGenerating: true,
    pendingGenerateQuestion: trimmedQuestion || null,
    error: null,
  }));

  try {
    const res = await api.generateCivitaiAnalyticsBrief({
      days: params.windowDays,
      modelId: params.modelIdFilter || null,
      focus,
      customQuestion: trimmedQuestion || null,
      timeZone: getBrowserTimeZone(),
    });
    mutationVersion += 1;
    setState((prev) => ({
      ...prev,
      briefs: [res.brief, ...prev.briefs.filter((b) => b.id !== res.brief.id)],
      selectedId: res.brief.id,
      customQuestion: '',
      error: null,
    }));
  } catch (err: unknown) {
    setState((prev) => ({
      ...prev,
      error: getErrorMessage(err, 'Local LLM analysis failed.'),
    }));
  } finally {
    localGenerateInFlight = false;
    setState((prev) => ({
      ...prev,
      isGenerating: false,
      pendingGenerateQuestion: null,
      serverInFlightActive: false,
    }));
  }
}

/**
 * Submits a scoped follow-up question against a saved brief outside component unmount lifecycle.
 */
export async function askCivitaiBriefFollowup(briefId: number, rawQuestion: string): Promise<void> {
  const trimmed = rawQuestion.trim();
  if (!trimmed || localFollowupInFlight || state.isAskingFollowup) return;

  localFollowupInFlight = true;
  setState((prev) => ({
    ...prev,
    selectedId: briefId,
    isAskingFollowup: true,
    pendingFollowup: { briefId, question: trimmed },
    followupDraftByBriefId: {
      ...prev.followupDraftByBriefId,
      [briefId]: '',
    },
    error: null,
  }));

  try {
    const res = await api.askCivitaiAnalyticsBriefFollowup(briefId, trimmed, getBrowserTimeZone());
    mutationVersion += 1;
    setState((prev) => {
      const exists = prev.briefs.some((b) => b.id === res.brief.id);
      return {
        ...prev,
        briefs: exists
          ? prev.briefs.map((b) => (b.id === res.brief.id ? res.brief : b))
          : [res.brief, ...prev.briefs],
        error: null,
      };
    });
  } catch (err: unknown) {
    setState((prev) => ({
      ...prev,
      followupDraftByBriefId: {
        ...prev.followupDraftByBriefId,
        [briefId]: prev.followupDraftByBriefId[briefId] || trimmed,
      },
      error: getErrorMessage(err, 'Follow-up question failed.'),
    }));
  } finally {
    localFollowupInFlight = false;
    setState((prev) => ({
      ...prev,
      isAskingFollowup: false,
      pendingFollowup: null,
      serverInFlightActive: false,
    }));
  }
}

/**
 * Deletes a saved performance brief and updates the store selection cleanly.
 */
export async function deleteCivitaiBrief(id: number): Promise<void> {
  setState((prev) => ({ ...prev, error: null }));
  try {
    await api.deleteCivitaiAnalyticsBrief(id);
    mutationVersion += 1;
    setState((prev) => {
      const next = prev.briefs.filter((b) => b.id !== id);
      const nextDrafts = { ...prev.followupDraftByBriefId };
      delete nextDrafts[id];
      return {
        ...prev,
        briefs: next,
        selectedId: prev.selectedId === id ? (next[0]?.id ?? null) : prev.selectedId,
        followupDraftByBriefId: nextDrafts,
      };
    });
  } catch (err: unknown) {
    setState((prev) => ({
      ...prev,
      error: getErrorMessage(err, 'Failed to delete saved brief.'),
    }));
  }
}
