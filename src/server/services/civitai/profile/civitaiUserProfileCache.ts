import { db } from '../../../db.ts';
import {
  getCivitaiAppSetting as getAppSetting,
  setCivitaiAppSetting as setAppSetting,
} from '../core/civitaiParseUtils.ts';
import type { CivitaiUserProfileResponse } from '../../../../shared/apiTypes.ts';

const PROFILE_CACHE_KEY = 'civitai_profile_cache_json';
const PROFILE_CACHE_KEY_TAG = 'civitai_profile_cache_key_tag';
const PROFILE_DAILY_SYNC_DATE_KEY = 'civitai_profile_daily_sync_date';

export const DAILY_PROFILE_SYNC_HOUR_PT = 17;
export const DAILY_PROFILE_SYNC_MINUTE_PT = 45;

export interface CivitaiUserProfileDeps {
  apiKey?: string;
  fetchFn?: typeof fetch;
  whoamiFn?: () => Promise<{
    userId?: number | null;
    username: string | null;
    tier?: string | null;
    muted?: boolean;
    isOnboarded?: boolean;
    isModerator?: boolean;
    raw?: Record<string, any> | null;
  }>;
}

let cachedProfile: {
  fetchedAt: number;
  keyPrefix: string;
  data: CivitaiUserProfileResponse;
} | null = null;

export function getInMemoryProfileCache(keyPrefix: string): CivitaiUserProfileResponse | null {
  if (cachedProfile && cachedProfile.keyPrefix === keyPrefix) {
    return cachedProfile.data;
  }
  return null;
}

export function setInMemoryProfileCache(
  keyPrefix: string,
  data: CivitaiUserProfileResponse
): void {
  cachedProfile = { fetchedAt: Date.now(), keyPrefix, data };
}

/** Clears cached Civitai user profile from memory and SQLite (for tests or key changes). */
export function clearCivitaiUserProfileCache(): void {
  cachedProfile = null;
  try {
    db.prepare(`DELETE FROM app_settings WHERE key IN (?, ?, ?)`).run(
      PROFILE_CACHE_KEY,
      PROFILE_CACHE_KEY_TAG,
      PROFILE_DAILY_SYNC_DATE_KEY
    );
  } catch {
    // Ignore if DB not initialized
  }
}

/** Returns current Pacific calendar date (`YYYY-MM-DD`) and minutes since midnight in America/Los_Angeles. */
export function getPacificClockParts(now: Date = new Date()): {
  dateKey: string;
  hour: number;
  minute: number;
  totalMinutes: number;
} {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = formatter.formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const rawHour = Number(get('hour'));
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(get('minute'));
  return {
    dateKey: `${year}-${month}-${day}`,
    hour,
    minute,
    totalMinutes: hour * 60 + minute,
  };
}

export function readPersistedProfileCache(keyPrefix: string): CivitaiUserProfileResponse | null {
  try {
    if (getAppSetting(PROFILE_CACHE_KEY_TAG) !== keyPrefix) return null;
    const raw = getAppSetting(PROFILE_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CivitaiUserProfileResponse;
    if (!parsed || typeof parsed !== 'object' || !parsed.connected) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function writePersistedProfileCache(
  keyPrefix: string,
  data: CivitaiUserProfileResponse
): void {
  try {
    setAppSetting(PROFILE_CACHE_KEY_TAG, keyPrefix);
    setAppSetting(PROFILE_CACHE_KEY, JSON.stringify(data));
  } catch {
    // Non-fatal if settings write fails
  }
}

export function getLastDailyProfileSyncDate(): string | null {
  return getAppSetting(PROFILE_DAILY_SYNC_DATE_KEY);
}

export function setLastDailyProfileSyncDate(dateKey: string): void {
  setAppSetting(PROFILE_DAILY_SYNC_DATE_KEY, dateKey);
}
