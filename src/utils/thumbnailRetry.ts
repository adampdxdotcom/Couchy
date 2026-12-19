import type React from 'react';

/**
 * Self-healing `<img>` error handler for local Couchy thumbnails:
 * 1) First failure: retries once with `retry=1` to bypass browser cache and trigger server rebuild.
 * 2) Second failure: falls back to the original image URL if available.
 */
export function handleThumbnailError(
  event: React.SyntheticEvent<HTMLImageElement>,
  fallbackUrl?: string | null
): void {
  const img = event.currentTarget;
  const stage = img.dataset.thumbRetry || '0';

  if (stage === '0') {
    img.dataset.thumbRetry = '1';
    const currentSrc = img.getAttribute('src') || img.src;
    if (currentSrc && currentSrc.includes('/thumbnail')) {
      const sep = currentSrc.includes('?') ? '&' : '?';
      img.src = `${currentSrc}${sep}retry=1`;
      return;
    }
  }

  if (stage !== '2' && fallbackUrl && img.getAttribute('src') !== fallbackUrl) {
    img.dataset.thumbRetry = '2';
    img.src = fallbackUrl;
  }
}
