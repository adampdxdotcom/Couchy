import type {
  GenerationStatsResponse,
  HelpReadmePayload,
  LibraryUsageStatsResponse,
  ModelCleanupStatus,
  StatsGranularity,
  StatsPeriod,
  StorageUsageStatsResponse,
  VisualTaggerStatus,
} from '../shared/types.ts';
import type {
  AuthStatusResponse,
  AuthUser,
  DatabaseBackupEntry,
  DatabaseRestoreResult,
  GenerationReadinessResponse,
  HealthConfigSnapshot,
  HealthResponse,
  ScanJobRecord,
  UpdateConfigPayload,
} from '../shared/apiTypes.ts';
import { requestJson } from './http.ts';

/**
 * Auth, system configuration, scanner, backups, visual tagger, help, and stats endpoints.
 */
export const systemApi = {
  // Authentication (opt-in via AUTH_ENABLED=true)
  getAuthStatus: () => requestJson<AuthStatusResponse>('/api/auth/me'),

  setupInitialAdmin: (payload: { username: string; password: string }) =>
    requestJson<{ user: AuthUser }>('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  login: (payload: { username: string; password: string }) =>
    requestJson<{ user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  logout: () =>
    requestJson<{ ok: boolean }>('/api/auth/logout', {
      method: 'POST',
    }),

  changePassword: (payload: { currentPassword: string; newPassword: string }) =>
    requestJson<{ ok: boolean; revokedOtherSessions: number }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  logoutOtherSessions: () =>
    requestJson<{ ok: boolean; revokedCount: number }>('/api/auth/logout-all', {
      method: 'POST',
    }),

  // Health, Config & Cleanup
  getHealth: () => requestJson<HealthResponse>('/api/health'),

  updateConfig: (payload: UpdateConfigPayload) =>
    requestJson<{ ok: boolean; config: HealthConfigSnapshot }>('/api/config', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  getModelCleanupStatus: () => requestJson<ModelCleanupStatus>('/api/models/cleanup'),

  updateModelCleanupConfig: (payload: { enabled?: boolean; retentionHours?: number }) =>
    requestJson<ModelCleanupStatus>('/api/models/cleanup', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  runModelCleanup: (action: 'scan' | 'clean_due' | 'clean_all') =>
    requestJson<{ status: ModelCleanupStatus; deletedFiles: string[]; freedBytes: number }>(
      '/api/models/cleanup/run',
      { method: 'POST', body: JSON.stringify({ action }) }
    ),

  // Library Scans
  triggerScan: (scanType: 'incremental' | 'full' | 'reconcile' | 'rebuild_metadata' = 'incremental') =>
    requestJson<{ jobId: number; scan: ScanJobRecord | null }>('/api/scans/trigger', {
      method: 'POST',
      body: JSON.stringify({ scanType }),
    }),

  getScans: () =>
    requestJson<{ active: ScanJobRecord | null; history: ScanJobRecord[] }>('/api/scans'),

  verifyThumbnails: (mode: 'full' | 'recent' = 'full') =>
    requestJson<{
      mode: 'full' | 'recent';
      scanned: number;
      valid: number;
      repaired: number;
      missingOriginal: number;
      failed: number;
      skippedAlreadyRunning?: boolean;
      durationMs: number;
    }>('/api/thumbnails/verify', {
      method: 'POST',
      body: JSON.stringify({ mode }),
    }),

  // Backups
  getBackups: () =>
    requestJson<{ integrityOk: boolean; backups: DatabaseBackupEntry[] }>('/api/backups'),

  createBackup: (label = 'manual') =>
    requestJson<{ backup: DatabaseBackupEntry }>('/api/backups/create', {
      method: 'POST',
      body: JSON.stringify({ label }),
    }),

  getBackupDownloadUrl: (filename: string) =>
    `/api/backups/${encodeURIComponent(filename)}/download`,

  restoreBackupSnapshot: (filename: string) =>
    requestJson<{ ok: boolean; result: DatabaseRestoreResult }>('/api/backups/restore', {
      method: 'POST',
      body: JSON.stringify({ filename }),
    }),

  restoreBackupUpload: async (
    file: File
  ): Promise<{ ok: boolean; result: DatabaseRestoreResult }> => {
    // Strip non-ASCII chars for safe HTTP header transport; server only uses this for display/logging
    const headerName = file.name.replace(/[^\x20-\x7E]/g, '_').slice(0, 120) || 'uploaded-backup.db';
    const res = await fetch('/api/backups/restore-upload', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/octet-stream',
        'X-Requested-With': 'Couchy',
        'X-Backup-Filename': headerName,
      },
      body: file,
    });
    if (!res.ok) {
      let errMsg = `HTTP ${res.status}`;
      let errCode: string | undefined;
      try {
        const body = await res.json();
        if (body.error) errMsg = body.error;
        if (body.code) errCode = String(body.code);
      } catch {
        // ignore parse error
      }
      if (res.status === 401 && errCode === 'AUTH_REQUIRED' && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('couchy:auth-required'));
      }
      const err = new Error(errMsg) as Error & { code?: string; status?: number };
      err.code = errCode;
      err.status = res.status;
      throw err;
    }
    return res.json() as Promise<{ ok: boolean; result: DatabaseRestoreResult }>;
  },

  // Visual Keyword Tagger (WD14 ONNX)
  getVisualTaggerStatus: () => requestJson<VisualTaggerStatus>('/api/tagger/status'),

  updateVisualTaggerConfig: (payload: {
    enabled?: boolean;
    threshold?: number;
    device?: 'cpu' | 'gpu';
  }) =>
    requestJson<VisualTaggerStatus>('/api/tagger/config', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  controlVisualTaggerQueue: (
    action: 'pause' | 'resume' | 'scan_unindexed' | 'rescan_all'
  ) =>
    requestJson<VisualTaggerStatus>('/api/tagger/control', {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),

  // Help & User Manual Docs Assistant
  getHelpReadme: () => requestJson<HelpReadmePayload>('/api/help/readme'),

  askHelpAssistant: (messages: Array<{ role: 'user' | 'assistant'; content: string }>) =>
    requestJson<{
      reply: string;
      matchedSections: Array<{ id: string; title: string; chapterTitle?: string }>;
      modelUsed: string;
    }>('/api/help/ask', {
      method: 'POST',
      body: JSON.stringify({ messages }),
    }),

  // System Stats & Readiness
  getGenerationStats: (params: {
    period: StatsPeriod;
    granularity: StatsGranularity;
    anchorDate: string;
    tzOffsetMinutes: number;
  }) => {
    const qs = new URLSearchParams({
      period: params.period,
      granularity: params.granularity,
      anchorDate: params.anchorDate,
      tzOffsetMinutes: String(params.tzOffsetMinutes),
    });
    return requestJson<GenerationStatsResponse>(`/api/stats/generations?${qs.toString()}`);
  },

  getStorageStats: () => requestJson<StorageUsageStatsResponse>('/api/stats/storage'),

  getLibraryUsageStats: () => requestJson<LibraryUsageStatsResponse>('/api/stats/library-usage'),

  getGenerationReadiness: () =>
    requestJson<GenerationReadinessResponse>('/api/system/readiness'),

  setDefaultWorkflowUnet: (unetName: string) =>
    requestJson<GenerationReadinessResponse>('/api/system/readiness/default-unet', {
      method: 'PATCH',
      body: JSON.stringify({ unetName }),
    }),
};
