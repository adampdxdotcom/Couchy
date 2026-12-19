import React, { useCallback, useEffect, useState } from 'react';
import { api } from '../../../api/client.ts';
import type { CivitaiDigestWindowDays } from '../../../shared/civitaiAnalyticsDigestTypes.ts';
import { CivitaiInsightsAiBriefCard } from './CivitaiInsightsAiBriefCard.tsx';
import {
  CIVITAI_DIGEST_WINDOW_OPTIONS,
  CivitaiAnalyticsToolbar,
  type CivitaiAnalyticsModelOption,
} from './CivitaiAnalyticsToolbar.tsx';
import { loadCivitaiBriefs } from './civitaiBriefRunStore.ts';

interface CivitaiAdvisorTabProps {
  refreshToken: number;
}

/**
 * Dedicated Advisor sub-tab inside the Civitai workspace.
 * Houses the on-demand Local LLM Performance Brief and follow-up Q&A
 * with independent timeframe and optional single-model scope controls.
 */
export const CivitaiAdvisorTab: React.FC<CivitaiAdvisorTabProps> = ({ refreshToken }) => {
  const [windowDays, setWindowDays] = useState<CivitaiDigestWindowDays>(30);
  const [modelIdFilter, setModelIdFilter] = useState<string>('');
  const [modelOptions, setModelOptions] = useState<CivitaiAnalyticsModelOption[]>([]);
  const [isRefreshing, setIsRefreshing] = useState(false);

  // Load the model list from the local SQLite analytics digest for optional single-model scoping
  const loadModelOptions = useCallback(async () => {
    try {
      const res = await api.getCivitaiAnalyticsDigest({ days: windowDays, modelId: null });
      setModelOptions(res.models.map((m) => ({ id: m.civitaiModelId, name: m.name })));
    } catch {
      // Keep existing model options if refresh fails transiently
    }
  }, [windowDays]);

  useEffect(() => {
    void loadModelOptions();
  }, [loadModelOptions]);

  useEffect(() => {
    if (refreshToken > 0) {
      void loadModelOptions();
      void loadCivitaiBriefs();
    }
  }, [refreshToken, loadModelOptions]);

  const handleRefresh = async () => {
    if (isRefreshing) return;
    setIsRefreshing(true);
    try {
      await Promise.all([loadModelOptions(), loadCivitaiBriefs()]);
    } finally {
      setIsRefreshing(false);
    }
  };

  const modelNameFilter = modelIdFilter
    ? (modelOptions.find((m) => m.id === modelIdFilter)?.name ?? `Model #${modelIdFilter}`)
    : null;

  return (
    <div className="space-y-4">
      <CivitaiAnalyticsToolbar
        title="Performance Advisor"
        subtitle="On-demand local LLM performance briefs & follow-up Q&A grounded in your Civitai telemetry"
        period={{
          value: windowDays,
          options: CIVITAI_DIGEST_WINDOW_OPTIONS,
          onChange: setWindowDays,
        }}
        modelFilter={{
          value: modelIdFilter,
          options: modelOptions,
          onChange: setModelIdFilter,
          ariaLabel: 'Scope advisor analysis by model',
        }}
        refresh={{
          onClick: () => void handleRefresh(),
          isLoading: isRefreshing,
        }}
      />

      <CivitaiInsightsAiBriefCard
        windowDays={windowDays}
        modelIdFilter={modelIdFilter}
        modelNameFilter={modelNameFilter}
      />
    </div>
  );
};
