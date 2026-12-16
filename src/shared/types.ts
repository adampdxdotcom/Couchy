/**
 * Barrel re-export of shared Frontend/Backend TypeScript contracts.
 * Individual domain modules live in `src/shared/*Types.ts`.
 */

export * from './galleryTypes.ts';
export * from './characterTypes.ts';
export * from './modelTypes.ts';
export * from './generationTypes.ts';
export * from './presetAndPillTypes.ts';
export * from './systemStatsTypes.ts';

export {
  ASPECT_RATIO_PRESETS,
  RESOLUTION_SELECTOR_OPTIONS,
  type ResolutionSelectorRatio,
  type AspectRatioOption,
  normalizeResolutionSelectorRatio,
} from './utils.ts';
