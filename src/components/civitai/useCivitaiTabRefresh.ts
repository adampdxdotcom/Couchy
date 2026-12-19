import { useEffect, useRef } from 'react';

interface UseCivitaiTabRefreshOptions {
  /** Whether this lazily-mounted sub-tab is currently visible to the user. */
  isActive: boolean;
  /** Incremented by explicit user Refresh actions in the workspace header/rail. */
  refreshToken: number;
  /** Incremented on the 60-second background auto-refresh timer. */
  silentRefreshToken?: number;
  /** Runs for an explicit workspace refresh. */
  onRefresh: () => void;
  /** Runs for a quiet background refresh (defaults to no-op if omitted). */
  onSilentRefresh?: () => void;
}

/**
 * Coordinates workspace refresh tokens for lazily-mounted Civitai sub-tabs:
 * - Ignores the initial token values on mount so newly visited tabs never double-fetch.
 * - Runs refreshes immediately only while the tab is active.
 * - Defers refreshes triggered while hidden so the tab refreshes once when revisited
 *   instead of polling every 60 seconds in the background.
 */
export function useCivitaiTabRefresh({
  isActive,
  refreshToken,
  silentRefreshToken = 0,
  onRefresh,
  onSilentRefresh,
}: UseCivitaiTabRefreshOptions): void {
  const lastRefreshTokenRef = useRef(refreshToken);
  const lastSilentTokenRef = useRef(silentRefreshToken);
  const pendingManualRef = useRef(false);
  const pendingSilentRef = useRef(false);

  const onRefreshRef = useRef(onRefresh);
  onRefreshRef.current = onRefresh;
  const onSilentRefreshRef = useRef(onSilentRefresh);
  onSilentRefreshRef.current = onSilentRefresh;

  // Handle explicit refresh token increments
  useEffect(() => {
    if (refreshToken === lastRefreshTokenRef.current) return;
    lastRefreshTokenRef.current = refreshToken;
    if (isActive) {
      pendingManualRef.current = false;
      pendingSilentRef.current = false;
      onRefreshRef.current();
    } else {
      pendingManualRef.current = true;
    }
  }, [refreshToken, isActive]);

  // Handle 60s silent auto-refresh ticks without polling hidden tabs
  useEffect(() => {
    if (silentRefreshToken === lastSilentTokenRef.current) return;
    lastSilentTokenRef.current = silentRefreshToken;
    if (!onSilentRefreshRef.current) return;
    if (isActive) {
      pendingSilentRef.current = false;
      onSilentRefreshRef.current();
    } else {
      pendingSilentRef.current = true;
    }
  }, [silentRefreshToken, isActive]);

  // Flush any single deferred refresh when the user switches back to this tab
  useEffect(() => {
    if (!isActive) return;
    if (pendingManualRef.current) {
      pendingManualRef.current = false;
      pendingSilentRef.current = false;
      onRefreshRef.current();
    } else if (pendingSilentRef.current) {
      pendingSilentRef.current = false;
      onSilentRefreshRef.current?.();
    }
  }, [isActive]);
}
