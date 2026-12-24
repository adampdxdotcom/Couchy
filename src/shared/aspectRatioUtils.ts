/**
 * Shared aspect-ratio presets, megapixel options, and resolution normalization helpers.
 */

export interface AspectRatioOption {
  value: string;
  shortRatio: string;
  short: string;
  label: string;
  boxW: number;
  boxH: number;
}

/**
 * Authoritative ComfyUI ResolutionSelector (Node #49) aspect_ratio options with display boxes.
 */
export const ASPECT_RATIO_PRESETS: AspectRatioOption[] = [
  { value: '1:1 (Square)', shortRatio: '1:1', short: '1:1', label: 'Square', boxW: 18, boxH: 18 },
  { value: '2:3 (Portrait Photo)', shortRatio: '2:3', short: '2:3', label: 'Portrait Photo', boxW: 14, boxH: 21 },
  { value: '3:2 (Photo)', shortRatio: '3:2', short: '3:2', label: 'Photo', boxW: 21, boxH: 14 },
  { value: '3:4 (Portrait Standard)', shortRatio: '3:4', short: '3:4', label: 'Portrait Std', boxW: 15, boxH: 20 },
  { value: '4:3 (Standard)', shortRatio: '4:3', short: '4:3', label: 'Standard', boxW: 20, boxH: 15 },
  { value: '9:16 (Portrait Widescreen)', shortRatio: '9:16', short: '9:16', label: 'Vertical Wide', boxW: 12, boxH: 22 },
  { value: '16:9 (Widescreen)', shortRatio: '16:9', short: '16:9', label: 'Widescreen', boxW: 22, boxH: 12 },
  { value: '21:9 (Ultrawide)', shortRatio: '21:9', short: '21:9', label: 'Ultrawide', boxW: 24, boxH: 10 },
];

export const RESOLUTION_SELECTOR_OPTIONS = ASPECT_RATIO_PRESETS;
export type ResolutionSelectorRatio = (typeof ASPECT_RATIO_PRESETS)[number]['value'];

export const MEGAPIXEL_PRESETS = [0.5, 1.0, 2.0, 3.0, 4.0, 8.0] as const;

/**
 * Normalizes any ratio string (shorthand, legacy label, or partial text) to the exact
 * string expected by ComfyUI's ResolutionSelector node.
 */
export function normalizeResolutionSelectorRatio(raw: string | undefined | null): string {
  const str = String(raw || '').trim();
  if (!str) return '2:3 (Portrait Photo)';

  // Exact match
  const exact = ASPECT_RATIO_PRESETS.find(
    (o) => o.value.toLowerCase() === str.toLowerCase()
  );
  if (exact) return exact.value;

  // Normalized digits e.g. "3:4", "3/4", "3x4"
  const match = str.match(/(\d+(?:\.\d+)?)\s*[:\/x]\s*(\d+(?:\.\d+)?)/i);
  if (match) {
    const num = `${match[1]}:${match[2]}`;
    const byShort = ASPECT_RATIO_PRESETS.find((o) => o.shortRatio === num);
    if (byShort) return byShort.value;
  }

  // Common descriptive aliases
  const lower = str.toLowerCase();
  if (lower.includes('square')) return '1:1 (Square)';
  if (lower.includes('ultrawide') || lower.includes('21:9')) return '21:9 (Ultrawide)';
  if (lower.includes('vertical') || lower.includes('9:16')) return '9:16 (Portrait Widescreen)';
  if (lower.includes('widescreen') || lower.includes('16:9')) return '16:9 (Widescreen)';
  if (lower.includes('golden') || (lower.includes('portrait') && lower.includes('3:4'))) return '3:4 (Portrait Standard)';
  if (lower.includes('portrait')) return '2:3 (Portrait Photo)';
  if (lower.includes('landscape') && lower.includes('3:2')) return '3:2 (Photo)';
  if (lower.includes('classic') || lower.includes('tv') || lower.includes('4:3')) return '4:3 (Standard)';

  return str;
}

/**
 * Calculates aspect ratio from pixel width and height and finds the closest
 * standard ComfyUI ResolutionSelector preset.
 */
export function resolveClosestAspectRatio(width: number, height: number): string {
  if (!width || !height || width <= 0 || height <= 0) {
    return '2:3 (Portrait Photo)';
  }

  const ratio = width / height;

  const presets: { value: string; ratio: number }[] = [
    { value: '1:1 (Square)', ratio: 1.0 },
    { value: '2:3 (Portrait Photo)', ratio: 2 / 3 },
    { value: '3:2 (Photo)', ratio: 3 / 2 },
    { value: '3:4 (Portrait Standard)', ratio: 3 / 4 },
    { value: '4:3 (Standard)', ratio: 4 / 3 },
    { value: '9:16 (Portrait Widescreen)', ratio: 9 / 16 },
    { value: '16:9 (Widescreen)', ratio: 16 / 9 },
    { value: '21:9 (Ultrawide)', ratio: 21 / 9 },
  ];

  let bestMatch = '2:3 (Portrait Photo)';
  let minDiff = Infinity;

  for (const item of presets) {
    const diff = Math.abs(Math.log(ratio / item.ratio));
    if (diff < minDiff) {
      minDiff = diff;
      bestMatch = item.value;
    }
  }

  return bestMatch;
}

/**
 * Returns a short aspect ratio string (e.g. "2:3", "16:9", "1:1") for given pixel dimensions.
 * Snaps to standard presets when within ~6% tolerance (accounting for 8/16px latent rounding),
 * otherwise reduces by greatest common divisor.
 */
export function formatImageAspectRatio(width: number, height: number): string {
  if (!width || !height || width <= 0 || height <= 0) return '';
  const ratio = width / height;
  const presets: { short: string; ratio: number }[] = [
    { short: '1:1', ratio: 1.0 },
    { short: '2:3', ratio: 2 / 3 },
    { short: '3:2', ratio: 3 / 2 },
    { short: '3:4', ratio: 3 / 4 },
    { short: '4:3', ratio: 4 / 3 },
    { short: '9:16', ratio: 9 / 16 },
    { short: '16:9', ratio: 16 / 9 },
    { short: '21:9', ratio: 21 / 9 },
  ];

  let bestShort = '';
  let minDiff = Infinity;
  for (const p of presets) {
    const diff = Math.abs(Math.log(ratio / p.ratio));
    if (diff < minDiff) {
      minDiff = diff;
      bestShort = p.short;
    }
  }
  if (minDiff < 0.06 && bestShort) {
    return bestShort;
  }

  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const divisor = gcd(Math.round(width), Math.round(height));
  return `${Math.round(width / divisor)}:${Math.round(height / divisor)}`;
}

/**
 * Matches pixel dimensions to one of Couchy's standard ASPECT_RATIO_PRESETS within ~6% tolerance
 * (accounting for latent rounding). Returns the preset's canonical value or null if non-standard.
 */
export function matchAspectRatioPreset(width: number, height: number): string | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  const ratio = width / height;
  let bestValue: string | null = null;
  let minDiff = Infinity;

  for (const preset of ASPECT_RATIO_PRESETS) {
    const [wStr, hStr] = preset.shortRatio.split(':');
    const presetRatio = Number(wStr) / Number(hStr);
    if (!Number.isFinite(presetRatio) || presetRatio <= 0) continue;
    const diff = Math.abs(Math.log(ratio / presetRatio));
    if (diff < minDiff) {
      minDiff = diff;
      bestValue = preset.value;
    }
  }

  return minDiff < 0.06 ? bestValue : null;
}
