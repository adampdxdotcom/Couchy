import type { Router } from 'express';
import {
  checkLmStudioStatus,
  deleteLmStudioGuidingTemplate,
  listLmStudioGuidingTemplates,
  saveLmStudioGuidingTemplate,
  updateLmStudioSettings,
} from '../services/llm/llmClientService.ts';
import {
  converseQuickGenPrompt,
  generatePhotoSetPromptsWithAgent,
} from '../services/llm/llmAgentService.ts';
import { executeProgressiveAgentBatch } from '../services/llm/batchExpansionService.ts';
import type {
  GenerationLoraSelection,
  LlmCharacterContextInput,
  QuickGenChatMessage,
} from '../../shared/types.ts';
import { MAX_GENERATION_CHARACTERS } from '../services/characterBatchUtils.ts';
import { getErrorMessage } from '../utils/httpError.ts';

/** Validates and normalizes up to 2 character profiles for Local LLM routes. */
function parseLlmCharactersInput(raw: unknown): LlmCharacterContextInput[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const result: LlmCharacterContextInput[] = [];
  for (const item of raw) {
    if (result.length >= MAX_GENERATION_CHARACTERS) break;
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === 'string' ? rec.name.trim() : '';
    if (!name) continue;
    result.push({
      name,
      description: typeof rec.description === 'string' ? rec.description : undefined,
      physicalDescription:
        typeof rec.physicalDescription === 'string' ? rec.physicalDescription : undefined,
      triggerWord: typeof rec.triggerWord === 'string' ? rec.triggerWord : undefined,
    });
  }
  return result.length > 0 ? result : undefined;
}

/** Registers Local LLM / LM Studio status, config, templates, prompt expansion, and chat routes. */
export function registerGenerationLlmRoutes(router: Router): void {
  /** GET /api/generation/lmstudio/status */
  router.get('/lmstudio/status', async (req, res) => {
    const customUrl = typeof req.query.baseUrl === 'string' ? req.query.baseUrl : undefined;
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const status = await checkLmStudioStatus(customUrl, { forceRefresh });
    res.json(status);
  });

  /** POST /api/generation/lmstudio/config */
  router.post('/lmstudio/config', async (req, res) => {
    try {
      const updated = updateLmStudioSettings(req.body || {});
      const status = await checkLmStudioStatus(updated.baseUrl, { forceRefresh: true });
      res.json(status);
    } catch (err: unknown) {
      res.status(400).json({ error: getErrorMessage(err, 'Failed to update Local LLM settings.') });
    }
  });

  /** GET /api/generation/lmstudio/templates */
  router.get('/lmstudio/templates', (_req, res) => {
    res.json({ items: listLmStudioGuidingTemplates() });
  });

  /** POST /api/generation/lmstudio/templates */
  router.post('/lmstudio/templates', (req, res) => {
    try {
      const result = saveLmStudioGuidingTemplate(req.body || {});
      res.json(result);
    } catch (err: unknown) {
      res.status(400).json({ error: getErrorMessage(err, 'Failed to save guiding template.') });
    }
  });

  /** DELETE /api/generation/lmstudio/templates/:id */
  router.delete('/lmstudio/templates/:id', (req, res) => {
    try {
      const id = Number(req.params.id);
      const items = deleteLmStudioGuidingTemplate(id);
      res.json({ ok: true, items });
    } catch (err: unknown) {
      res.status(400).json({ error: getErrorMessage(err, 'Failed to delete guiding template.') });
    }
  });

  /** POST /api/generation/lmstudio/generate-prompts */
  router.post('/lmstudio/generate-prompts', async (req, res) => {
    try {
      const {
        characters,
        characterName,
        characterDescription,
        characterPhysicalDescription,
        loraNames,
        theme,
        count,
        basePromptTemplate,
        guidingTemplateId,
        expansionDirective,
        modelOverride,
        baseUrlOverride,
        chatMessages,
      } = req.body || {};

      if (!theme?.trim()) {
        return res.status(400).json({ error: 'Please enter a photo set concept or theme.' });
      }

      const result = await generatePhotoSetPromptsWithAgent({
        characters: parseLlmCharactersInput(characters),
        characterName: characterName || 'Character',
        characterDescription: characterDescription || '',
        characterPhysicalDescription: characterPhysicalDescription || '',
        loraNames: Array.isArray(loraNames) ? loraNames : [],
        theme: theme.trim(),
        count: Number(count) || 4,
        basePromptTemplate:
          basePromptTemplate ||
          'masterpiece, best quality, portrait of {character}, {lora}, {theme}',
        guidingTemplateId: guidingTemplateId ? Number(guidingTemplateId) : undefined,
        expansionDirective: typeof expansionDirective === 'string' ? expansionDirective : undefined,
        modelOverride,
        baseUrlOverride,
        chatMessages: Array.isArray(chatMessages) ? chatMessages : undefined,
      });

      res.json(result);
    } catch (err: unknown) {
      res.status(400).json({ error: getErrorMessage(err, 'Failed to generate photo set prompts.') });
    }
  });

  /**
   * POST /api/generation/lmstudio/submit-agent-batch
   * Authors Shot 1 immediately and dispatches to ComfyUI, then expands and queues Shots 2..N
   * sequentially in the background into the same batch and multi_shot series.
   */
  router.post('/lmstudio/submit-agent-batch', async (req, res) => {
    try {
      const body = (req.body || {}) as {
        characterId?: number | null;
        characterIds?: number[];
        characters?: LlmCharacterContextInput[];
        characterName?: string;
        characterDescription?: string;
        characterPhysicalDescription?: string;
        workflowId?: number;
        theme?: string;
        count?: number;
        aspectRatio?: string;
        megapixels?: number;
        steps?: number;
        triggerWord?: string;
        negativePrompt?: string;
        loras?: GenerationLoraSelection[];
        checkpointName?: string | null;
        seriesId?: number | null;
        branchFromImageId?: number | null;
        inspirationFilename?: string | null;
        inspirationSourceUrl?: string | null;
        inspirationSourceImageId?: number | null;
        chatMessages?: Array<{ role: string; content: string }>;
        chatSnapshot?: QuickGenChatMessage[];
        tags?: string[];
      };
      if (!body.workflowId) {
        return res.status(400).json({ error: 'Please select a ComfyUI workflow.' });
      }
      if (!body.theme?.trim()) {
        return res.status(400).json({ error: 'Please enter a photo set concept or theme.' });
      }

      const { batch, batches, totalCount, usedLmStudio, progressiveTask } =
        await executeProgressiveAgentBatch({
          workflowId: Number(body.workflowId),
          characterId: body.characterId ?? null,
          characterIds: Array.isArray(body.characterIds) ? body.characterIds : undefined,
          characters: parseLlmCharactersInput(body.characters),
          characterName: body.characterName || 'Character',
          characterDescription: body.characterDescription || '',
          characterPhysicalDescription: body.characterPhysicalDescription || '',
          loras: Array.isArray(body.loras) ? body.loras : [],
          checkpointName: body.checkpointName,
          triggerWord: body.triggerWord,
          negativePrompt: body.negativePrompt ?? '',
          aspectRatio: body.aspectRatio || '2:3 (Portrait Photo)',
          megapixels: body.megapixels,
          steps: body.steps,
          theme: body.theme.trim(),
          count: Math.max(1, Math.min(20, Number(body.count) || 4)),
          seriesId: body.seriesId ?? null,
          branchFromImageId: body.branchFromImageId ?? null,
          inspirationFilename: body.inspirationFilename ?? null,
          inspirationSourceUrl: body.inspirationSourceUrl ?? null,
          inspirationSourceImageId: body.inspirationSourceImageId ?? null,
          chatMessages: Array.isArray(body.chatMessages) ? body.chatMessages : undefined,
          chatSnapshot: body.chatSnapshot,
          tags: Array.isArray(body.tags) ? body.tags : undefined,
        });

      if (progressiveTask) {
        void progressiveTask.catch(() => {
          // Errors are already logged and recorded per-item inside runProgressiveAgentBatchShots
        });
      }

      res.json({ batch, batches, totalCount, usedLmStudio });
    } catch (err: unknown) {
      res.status(400).json({ error: getErrorMessage(err, 'Failed to expand and submit agent batch.') });
    }
  });

  /**
   * POST /api/generation/lmstudio/chat
   * Interactive multi-turn Quick Gen Agent Conversation mode via Local LLM.
   */
  router.post('/lmstudio/chat', async (req, res) => {
    try {
      const {
        messages,
        characters,
        characterName,
        characterDescription,
        characterPhysicalDescription,
        loraNames,
        excludedLoras,
        activePresetName,
        batchCount,
      } = req.body || {};
      if (!Array.isArray(messages) || messages.length === 0) {
        return res.status(400).json({ error: 'Please enter a message to start the conversation.' });
      }
      const result = await converseQuickGenPrompt({
        messages,
        characters: parseLlmCharactersInput(characters),
        characterName: characterName ? String(characterName) : undefined,
        characterDescription: characterDescription ? String(characterDescription) : undefined,
        characterPhysicalDescription: characterPhysicalDescription
          ? String(characterPhysicalDescription)
          : undefined,
        loraNames: Array.isArray(loraNames) ? loraNames.map(String) : [],
        excludedLoras: Array.isArray(excludedLoras) ? excludedLoras.map(String) : [],
        activePresetName: activePresetName ? String(activePresetName) : undefined,
        batchCount: batchCount ? Number(batchCount) : 1,
      });
      res.json(result);
    } catch (err: unknown) {
      res.status(400).json({ error: getErrorMessage(err, 'Failed to converse with Local LLM.') });
    }
  });
}
