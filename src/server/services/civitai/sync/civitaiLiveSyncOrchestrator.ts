import { appConfig } from '../../../config.ts';
import { notifyWorkspaceDataChanged } from '../../comfyuiLiveMonitor.ts';
import { syncCivitaiBuzzLivePulse } from '../buzz/civitaiBuzzSyncService.ts';
import { syncLiveCivitaiProfileStats } from '../profile/civitaiLiveProfileStatsService.ts';
import { getCivitaiUploadedModelsPerformance } from '../models/civitaiModelPerformanceService.ts';
import { syncCivitaiTelemetryIfDue } from './civitaiTelemetryCollectorService.ts';

export interface LiveCampaignTelemetrySyncResult {
  ran: boolean;
  profileUpdated: boolean;
  buzzInserted: number;
  telemetryInserted: number;
}

let inFlightCampaignSync: Promise<LiveCampaignTelemetrySyncResult> | null = null;

/**
 * Pulls live Civitai telemetry into SQLite on demand before computing Campaign metrics
 * or running a Campaign Coach check-in.
 *
 * - `includeAnalyticsRollup: true` (explicit "Refresh Telemetry" button): refreshes
 *   profile/followers, uploaded models, Buzz ledger, and forces ClickHouse analytics.
 * - `includeAnalyticsRollup: false` (Coach Check-In fast pre-sync): refreshes live
 *   profile/followers, uploaded models, Buzz ledger, and only runs due analytics.
 */
export async function syncCivitaiCampaignTelemetryLive(options?: {
  includeAnalyticsRollup?: boolean;
}): Promise<LiveCampaignTelemetrySyncResult> {
  if (!appConfig.civitaiApiKey?.trim()) {
    return { ran: false, profileUpdated: false, buzzInserted: 0, telemetryInserted: 0 };
  }

  const includeAnalyticsRollup = Boolean(options?.includeAnalyticsRollup);
  if (inFlightCampaignSync && !includeAnalyticsRollup) {
    return inFlightCampaignSync;
  }

  const run = async (): Promise<LiveCampaignTelemetrySyncResult> => {
    const [profileRes, _modelsRes, buzzRes, telemetryRes] = await Promise.allSettled([
      syncLiveCivitaiProfileStats(),
      getCivitaiUploadedModelsPerformance({ forceRefresh: true }),
      syncCivitaiBuzzLivePulse({ force: true }),
      syncCivitaiTelemetryIfDue({ force: includeAnalyticsRollup }),
    ]);

    const profileUpdated =
      profileRes.status === 'fulfilled' && Boolean(profileRes.value.changed);
    const buzzInserted =
      buzzRes.status === 'fulfilled' ? Number(buzzRes.value.insertedRows || 0) : 0;
    const telemetryInserted =
      telemetryRes.status === 'fulfilled' ? Number(telemetryRes.value.insertedTotal || 0) : 0;

    notifyWorkspaceDataChanged();

    return {
      ran: true,
      profileUpdated,
      buzzInserted,
      telemetryInserted,
    };
  };

  const promise = run().finally(() => {
    if (inFlightCampaignSync === promise) {
      inFlightCampaignSync = null;
    }
  });
  inFlightCampaignSync = promise;
  return promise;
}
