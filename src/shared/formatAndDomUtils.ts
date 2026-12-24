/**
 * Byte size formatting, clipboard helpers, portrait crop normalization, and URL validation.
 */

/**
 * Formats a byte count into human-readable B, KB, MB, or GB strings.
 */
export function formatBytes(bytes: number | null | undefined, fallback = 'Unknown size'): string {
  if (bytes === null || bytes === undefined || isNaN(bytes) || bytes < 0) {
    return fallback;
  }
  if (bytes === 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/**
 * Formats bytes directly to Megabytes with 1 decimal place.
 */
export function formatMb(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || isNaN(bytes) || bytes < 0) return '0.0 MB';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Copies text to clipboard using Clipboard API when available, falling back to a temporary
 * textarea + execCommand('copy') for non-HTTPS LAN origins or permission-restricted iframes.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (
    typeof navigator !== 'undefined' &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === 'function'
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }

  if (typeof document === 'undefined' || !document.body) {
    return false;
  }

  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.top = '0';
  textarea.style.left = '0';
  textarea.style.width = '2px';
  textarea.style.height = '2px';
  textarea.style.padding = '0';
  textarea.style.border = 'none';
  textarea.style.outline = 'none';
  textarea.style.boxShadow = 'none';
  textarea.style.background = 'transparent';
  textarea.style.opacity = '0';

  const previouslyFocused = document.activeElement as HTMLElement | null;
  document.body.appendChild(textarea);

  let copied = false;
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  } finally {
    document.body.removeChild(textarea);
    if (
      previouslyFocused &&
      previouslyFocused.isConnected &&
      typeof previouslyFocused.focus === 'function'
    ) {
      previouslyFocused.focus({ preventScroll: true });
    }
  }

  return copied;
}

/**
 * Validates and clamps a raw portrait framing payload into { x: 0..100, y: 0..100, zoom: 1..3 }.
 */
export function normalizePortraitCrop(raw: unknown): { x: number; y: number; zoom: number } | null {
  if (!raw) return null;
  let parsed: any = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object') return null;

  const rawX = Number(parsed.x);
  const rawY = Number(parsed.y);
  const rawZoom = Number(parsed.zoom);
  if (!Number.isFinite(rawX) || !Number.isFinite(rawY) || !Number.isFinite(rawZoom)) {
    return null;
  }

  return {
    x: Math.round(Math.min(100, Math.max(0, rawX)) * 10) / 10,
    y: Math.round(Math.min(100, Math.max(0, rawY)) * 10) / 10,
    zoom: Math.round(Math.min(3, Math.max(1, rawZoom)) * 100) / 100,
  };
}

/**
 * Builds non-destructive focal-point + zoom inline styles for portrait thumbnails.
 */
export function getPortraitImageStyle(crop?: { x: number; y: number; zoom: number } | null): {
  objectPosition: string;
  transformOrigin: string;
  transform?: string;
} | undefined {
  if (!crop) return undefined;
  const normalized = normalizePortraitCrop(crop);
  if (!normalized) return undefined;
  const pos = `${normalized.x}% ${normalized.y}%`;
  return {
    objectPosition: pos,
    transformOrigin: pos,
    transform: normalized.zoom > 1.001 ? `scale(${normalized.zoom})` : undefined,
  };
}

/**
 * Validates and normalizes an external http(s) URL, returning null for non-http(s) or invalid values.
 */
export function normalizeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}
