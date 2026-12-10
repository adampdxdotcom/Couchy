import { charactersApi } from './charactersApi.ts';
import { civitaiApi } from './civitaiApi.ts';
import { generationApi } from './generationApi.ts';
import { imagesApi } from './imagesApi.ts';
import { modelsApi } from './modelsApi.ts';
import { systemApi } from './systemApi.ts';

export { charactersApi, civitaiApi, generationApi, imagesApi, modelsApi, systemApi };

/**
 * Unified typed API client combining all domain-specific frontend API modules.
 */
export const api = {
  ...systemApi,
  ...imagesApi,
  ...charactersApi,
  ...modelsApi,
  ...generationApi,
  ...civitaiApi,
};
