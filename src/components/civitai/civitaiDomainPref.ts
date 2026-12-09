import { useCallback, useEffect, useState } from 'react';
import type { CivitaiDomain } from '../../shared/apiTypes.ts';

export const CIVITAI_RED_DOMAIN_STORAGE_KEY = 'couchy.civitai.useRedDomain';
const CIVITAI_RED_DOMAIN_EVENT = 'couchy:civitai-domain-change';

/** Reads the persisted Civitai Red toggle preference (defaults to ON / civitai.red). */
export function readCivitaiRedDomainPref(): boolean {
  try {
    const saved = window.localStorage.getItem(CIVITAI_RED_DOMAIN_STORAGE_KEY);
    if (saved === 'false' || saved === '0') return false;
    if (saved === 'true' || saved === '1') return true;
  } catch {
    // Ignore storage access errors in restricted contexts
  }
  return true;
}

/** Persists the Civitai Red toggle preference and notifies all mounted workspace components. */
export function writeCivitaiRedDomainPref(useRed: boolean): void {
  try {
    window.localStorage.setItem(CIVITAI_RED_DOMAIN_STORAGE_KEY, String(useRed));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
  window.dispatchEvent(new CustomEvent<boolean>(CIVITAI_RED_DOMAIN_EVENT, { detail: useRed }));
}

/**
 * Rewrites civitai.com / civitai.red hostnames to the preferred domain without
 * touching image CDN subdomains (image.civitai.com) or external hosts.
 */
export function resolveCivitaiUrl(rawUrl: string, useRed?: boolean): string {
  if (!rawUrl) return rawUrl;
  const activeDomain: CivitaiDomain = (useRed ?? readCivitaiRedDomainPref())
    ? 'civitai.red'
    : 'civitai.com';
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'civitai.com' ||
      host === 'www.civitai.com' ||
      host === 'civitai.red' ||
      host === 'www.civitai.red'
    ) {
      parsed.hostname = activeDomain;
      return parsed.toString();
    }
  } catch {
    // Keep original URL if malformed
  }
  return rawUrl;
}

/**
 * Subscribes a React component to live changes from the Creator Profile .com/.red switch
 * (both within the same tab and across open Couchy browser tabs).
 */
export function useCivitaiRedDomain(): {
  useRedDomain: boolean;
  activeDomain: CivitaiDomain;
  setUseRedDomain: (next: boolean) => void;
  resolveUrl: (rawUrl: string) => string;
} {
  const [useRedDomain, setUseRedDomainState] = useState<boolean>(readCivitaiRedDomainPref);

  useEffect(() => {
    const handleCustom = (e: Event) => {
      const detail = (e as CustomEvent<boolean>).detail;
      setUseRedDomainState(typeof detail === 'boolean' ? detail : readCivitaiRedDomainPref());
    };
    const handleStorage = (e: StorageEvent) => {
      if (e.key === CIVITAI_RED_DOMAIN_STORAGE_KEY) {
        setUseRedDomainState(readCivitaiRedDomainPref());
      }
    };
    window.addEventListener(CIVITAI_RED_DOMAIN_EVENT, handleCustom);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener(CIVITAI_RED_DOMAIN_EVENT, handleCustom);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  const setUseRedDomain = useCallback((next: boolean) => {
    setUseRedDomainState(next);
    writeCivitaiRedDomainPref(next);
  }, []);

  const resolveUrl = useCallback(
    (rawUrl: string) => resolveCivitaiUrl(rawUrl, useRedDomain),
    [useRedDomain]
  );

  return {
    useRedDomain,
    activeDomain: useRedDomain ? 'civitai.red' : 'civitai.com',
    setUseRedDomain,
    resolveUrl,
  };
}
