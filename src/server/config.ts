import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';

dotenv.config();

/**
 * Resolves a configurable directory path, falling back to a workspace-local path
 * when the Docker absolute default (/data/..., /app/data/..., /downloads) is not writable in non-Docker preview.
 */
function resolveStoragePath(envValue: string | undefined, dockerDefault: string, localFallback: string): string {
  const candidate = envValue?.trim() || dockerDefault;
  try {
    fs.mkdirSync(candidate, { recursive: true });
    return candidate;
  } catch {
    const resolvedLocal = path.resolve(process.cwd(), localFallback);
    fs.mkdirSync(resolvedLocal, { recursive: true });
    return resolvedLocal;
  }
}

function resolveDbFilePath(envValue: string | undefined): string {
  const candidate = envValue?.trim() || '/app/data/gallery.db';
  try {
    fs.mkdirSync(path.dirname(candidate), { recursive: true });
    return candidate;
  } catch {
    const localDir = path.resolve(process.cwd(), 'gallery-data');
    fs.mkdirSync(localDir, { recursive: true });
    return path.join(localDir, 'gallery.db');
  }
}

export type TrustProxySetting = boolean | number | string;

export interface AppConfig {
  port: number;
  comfyuiUrl: string;
  lmStudioUrl: string;
  localLlmApiKey: string;
  comfyuiOutputDir: string;
  comfyuiModelsDir: string;
  databasePath: string;
  thumbnailPath: string;
  backupPath: string;
  localModelsDir: string;
  downloadsDir: string;
  uploadedImagesDir: string;
  logsDir: string;
  civitaiApiKey: string;
  hfApiToken: string;
  authEnabled: boolean;
  authAdminUsername: string;
  authAdminPassword: string;
  trustProxy: TrustProxySetting;
  scheduledBackupHours: number;
}

function parseBoolEnv(raw: string | undefined): boolean {
  const normalized = String(raw || '').trim().toLowerCase();
  return normalized === 'true' || normalized === '1' || normalized === 'yes';
}

/**
 * Parses TRUST_PROXY into an Express `trust proxy` setting (false by default).
 * Accepts false/0, positive hop counts (e.g. "1"), "true", or Express subnet/CIDR lists.
 */
export function parseTrustProxyEnv(raw: string | undefined): TrustProxySetting {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return false;
  const lower = trimmed.toLowerCase();
  if (lower === 'false' || lower === '0' || lower === 'off' || lower === 'no') {
    return false;
  }
  if (lower === 'true' || lower === 'yes') {
    return true;
  }
  if (/^\d+$/.test(trimmed)) {
    const hops = Number(trimmed);
    return Number.isSafeInteger(hops) && hops > 0 ? hops : false;
  }
  return trimmed;
}

function resolveListenPort(): number {
  const eqArg = process.argv.find((arg) => arg.startsWith('--port='));
  if (eqArg) {
    const cliPort = Number(eqArg.slice('--port='.length));
    if (Number.isFinite(cliPort) && cliPort > 0) return cliPort;
  }
  const portFlagIdx = process.argv.indexOf('--port');
  if (portFlagIdx !== -1 && process.argv[portFlagIdx + 1]) {
    const cliPort = Number(process.argv[portFlagIdx + 1]);
    if (Number.isFinite(cliPort) && cliPort > 0) return cliPort;
  }
  const envPort = Number(process.env.PORT || 0);
  const explicitNginxPort = process.env.NGINX_PORT ? Number(process.env.NGINX_PORT) : null;
  const defaultAppPort = Number(process.env.DEFAULT_APP_PORT || 3000);
  // Avoid binding to the reverse-proxy nginx port only when NGINX_PORT is explicitly present and collides with PORT
  if (envPort > 0 && (explicitNginxPort === null || envPort !== explicitNginxPort)) {
    return envPort;
  }
  return Number.isFinite(defaultAppPort) && defaultAppPort > 0 ? defaultAppPort : 3000;
}

export const appConfig: AppConfig = {
  port: resolveListenPort(),
  comfyuiUrl: (process.env.COMFYUI_URL || 'http://comfyui:8188').replace(/\/+$/, ''),
  lmStudioUrl: (
    process.env.LOCAL_LLM_URL ||
    process.env.LLM_BASE_URL ||
    process.env.LM_STUDIO_URL ||
    'http://localhost:1234/v1'
  ).replace(/\/+$/, ''),
  localLlmApiKey: (
    process.env.LOCAL_LLM_API_KEY ||
    process.env.LLM_API_KEY ||
    process.env.LM_STUDIO_API_KEY ||
    ''
  ).trim(),
  comfyuiOutputDir: resolveStoragePath(process.env.COMFYUI_OUTPUT_DIR, '/data/output', 'mounted-data/output'),
  comfyuiModelsDir: resolveStoragePath(process.env.COMFYUI_MODELS_DIR, '/data/models', 'mounted-data/models'),
  databasePath: resolveDbFilePath(process.env.DATABASE_PATH),
  thumbnailPath: resolveStoragePath(
    process.env.THUMBNAIL_PATH === '/app/data/thumbnails' ? '/data/thumbnails' : process.env.THUMBNAIL_PATH,
    '/data/thumbnails',
    'data/thumbnails'
  ),
  backupPath: resolveStoragePath(process.env.BACKUP_PATH, '/app/data/backups', 'gallery-data/backups'),
  localModelsDir: resolveStoragePath(process.env.LOCAL_MODELS_DIR, '/app/data/local_models', 'data/local_models'),
  downloadsDir: resolveStoragePath(process.env.DOWNLOADS_DIR, '/downloads', 'model-downloads'),
  uploadedImagesDir: resolveStoragePath(process.env.UPLOADED_IMAGES_DIR, '/data/uploaded', 'data/uploaded'),
  logsDir: resolveStoragePath(process.env.LOGS_DIR, '/app/data/logs', 'data/logs'),
  civitaiApiKey: process.env.CIVITAI_API_KEY || '',
  hfApiToken: process.env.HF_API_TOKEN || '',
  authEnabled: parseBoolEnv(process.env.AUTH_ENABLED),
  authAdminUsername: (process.env.AUTH_ADMIN_USERNAME || '').trim(),
  authAdminPassword: process.env.AUTH_ADMIN_PASSWORD || '',
  trustProxy: parseTrustProxyEnv(process.env.TRUST_PROXY),
  scheduledBackupHours: 0,
};
