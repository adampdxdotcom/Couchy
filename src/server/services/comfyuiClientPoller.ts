import fs from 'fs';
import path from 'path';
import { db } from '../db.ts';
import { appConfig } from '../config.ts';
import { indexSingleImageFile, runDirectoryScan } from './scannerService.ts';
import { normalizeBatchCharacterIds } from './characterBatchUtils.ts';
import {
  COUCHY_COMFY_CLIENT_ID,
  isPromptActiveOrFinishedInComfy,
  isPromptCancelled,
  isPromptRecentlySubmitted,
  notifyImageIndexed,
} from './comfyuiLiveMonitor.ts';
import { liveMonitorState } from './liveMonitor/liveMonitorState.ts';
import { getErrorMessage } from '../../shared/errorUtils.ts';

export interface PolledComfyOutputResult {
  outputImageIds: number[];
  firstImageId: number | null;
  firstOutputSpec: { filename: string; subfolder: string } | null;
}

export interface PollComfyPromptOptions {
  promptId: string;
  characterId?: number | null;
  characterIds?: number[];
  maxAttempts?: number;
  intervalMs?: number;
  onSuccess: (result: PolledComfyOutputResult) => void | Promise<void>;
  onError?: (errorMessage: string) => void | Promise<void>;
  onTimeout?: () => void | Promise<void>;
}

function formatComfyHistoryError(messages: unknown): string {
  if (Array.isArray(messages)) {
    for (const msg of messages) {
      if (
        Array.isArray(msg) &&
        msg[0] === 'execution_error' &&
        msg[1] &&
        typeof msg[1] === 'object'
      ) {
        const details = msg[1] as Record<string, any>;
        const excMsg = String(details.exception_message || '').trim();
        const nodeType = String(details.node_type || '').trim();
        if (excMsg && nodeType) return `${nodeType}: ${excMsg}`;
        if (excMsg) return excMsg;
      }
    }
  }
  if (typeof messages === 'string' && messages.trim()) {
    return messages.trim();
  }
  return 'ComfyUI execution error';
}

/**
 * Polls ComfyUI `/history/<promptId>` until completion or error, indexes any generated
 * output files into SQLite, runs caller hooks, and notifies live gallery listeners.
 */
export function pollComfyPromptCompletion(options: PollComfyPromptOptions): void {
  const {
    promptId,
    characterId = null,
    characterIds,
    maxAttempts = 480,
    intervalMs = 2500,
    onSuccess,
    onError,
    onTimeout,
  } = options;
  const effectiveCharacterIds = normalizeBatchCharacterIds(characterIds, characterId);

  let consecutiveMissingFromQueue = 0;

  const tick = (attempt: number) => {
    if (isPromptCancelled(promptId)) {
      return;
    }
    if (attempt > maxAttempts) {
      Promise.resolve(onTimeout?.()).catch((err) => {
        console.warn(`ComfyUI poller timeout handler failed for ${promptId}:`, err);
      });
      return;
    }

    setTimeout(async () => {
      if (isPromptCancelled(promptId)) {
        return;
      }
      try {
        const res = await fetch(`${appConfig.comfyuiUrl}/history/${promptId}`);
        if (isPromptCancelled(promptId)) {
          return;
        }
        if (res.ok) {
          const hist = (await res.json()) as Record<string, any>;
          const entry = hist[promptId];
          if (entry) {
            if (isPromptCancelled(promptId)) {
              return;
            }
            if (entry.status?.status_str === 'error') {
              const errMsg = formatComfyHistoryError(entry.status?.messages);
              await onError?.(errMsg);
              return;
            }

            const outputImageIds: number[] = [];
            let firstOutputSpec: { filename: string; subfolder: string } | null = null;
            let anyIndexed = false;
            const outputs = entry.outputs || {};

            for (const nodeOut of Object.values(outputs) as any[]) {
              if (!Array.isArray(nodeOut?.images) || nodeOut.images.length === 0) continue;
              for (const imgSpec of nodeOut.images) {
                if (imgSpec?.type === 'temp') continue;
                const filename = imgSpec?.filename;
                const subfolder = imgSpec?.subfolder || '';
                if (!filename) continue;
                if (!firstOutputSpec) {
                  firstOutputSpec = { filename, subfolder };
                }

                const fullPath = path.join(appConfig.comfyuiOutputDir, subfolder, filename);
                if (fs.existsSync(fullPath)) {
                  const resIndex = await indexSingleImageFile(
                    fullPath,
                    appConfig.comfyuiOutputDir,
                    false,
                    effectiveCharacterIds.length > 0 ? effectiveCharacterIds : null
                  );
                  if (resIndex.imageId) {
                    outputImageIds.push(resIndex.imageId);
                    anyIndexed = true;
                  }
                } else {
                  const imgRow = db
                    .prepare('SELECT id FROM images WHERE filename = ? ORDER BY id DESC LIMIT 1')
                    .get(filename) as { id: number } | undefined;
                  if (imgRow) {
                    outputImageIds.push(imgRow.id);
                  }
                }
              }
            }

            await onSuccess({
              outputImageIds,
              firstImageId: outputImageIds[0] ?? null,
              firstOutputSpec,
            });

            if (anyIndexed || outputImageIds.length > 0) {
              notifyImageIndexed();
            } else {
              runDirectoryScan('incremental');
            }
            return;
          }

          // If ComfyUI has a fresh /queue snapshot (<15s old) and this prompt is absent from both
          // /history and /queue for 4 consecutive checks (~10s), it was cleared/dropped externally.
          const hasFreshQueueSnapshot =
            liveMonitorState.online &&
            liveMonitorState.lastQueueFetchMs > 0 &&
            Date.now() - liveMonitorState.lastQueueFetchMs < 15_000;
          if (
            attempt >= 10 &&
            hasFreshQueueSnapshot &&
            !isPromptRecentlySubmitted(promptId) &&
            !isPromptActiveOrFinishedInComfy(promptId)
          ) {
            consecutiveMissingFromQueue += 1;
            if (consecutiveMissingFromQueue >= 4) {
              await onTimeout?.();
              return;
            }
          } else {
            consecutiveMissingFromQueue = 0;
          }
        }
        tick(attempt + 1);
      } catch {
        tick(attempt + 1);
      }
    }, intervalMs);
  };

  tick(0);
}

/**
 * Tests connection to the configured ComfyUI instance and updates comfyui_instances.
 */
export async function testComfyUiConnection(customUrl?: string): Promise<{
  online: boolean;
  baseUrl: string;
  systemStats: any | null;
  error: string | null;
}> {
  const baseUrl = (customUrl || appConfig.comfyuiUrl).replace(/\/+$/, '');
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const res = await fetch(`${baseUrl}/system_stats`, { signal: controller.signal });
    clearTimeout(timer);

    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${baseUrl}/system_stats`);
    }
    const stats = await res.json();
    db.prepare(
      `UPDATE comfyui_instances
       SET base_url = ?, last_status = 'online', last_checked_at = datetime('now'), system_stats_json = ?
       WHERE is_default = 1`
    ).run(baseUrl, JSON.stringify(stats));
    appConfig.comfyuiUrl = baseUrl;
    return { online: true, baseUrl, systemStats: stats, error: null };
  } catch (err: unknown) {
    db.prepare(
      `UPDATE comfyui_instances
       SET base_url = ?, last_status = 'offline', last_checked_at = datetime('now')
       WHERE is_default = 1`
    ).run(baseUrl);
    return {
      online: false,
      baseUrl,
      systemStats: null,
      error: getErrorMessage(err, 'ComfyUI unreachable'),
    };
  }
}

/** Submits an API prompt graph to ComfyUI `/prompt` and returns its `prompt_id`. */
export async function postComfyPrompt(
  promptPayload: Record<string, any>,
  options?: { fallbackPrefix?: string; rejectionLabel?: string }
): Promise<string> {
  const fallbackPrefix = options?.fallbackPrefix || 'prompt';
  const rejectionLabel = options?.rejectionLabel || 'prompt';

  const res = await fetch(`${appConfig.comfyuiUrl}/prompt`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      prompt: promptPayload,
      client_id: COUCHY_COMFY_CLIENT_ID,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`ComfyUI rejected ${rejectionLabel} (${res.status}): ${errText}`);
  }

  const data = (await res.json()) as { prompt_id?: string };
  return data.prompt_id || `${fallbackPrefix}-${Date.now()}`;
}

/** Looks up the primary confirmed character linked to an indexed gallery image. */
export function getConfirmedCharacterForImage(imageId: number): {
  characterId: number | null;
  characterName: string | null;
} {
  const charRow = db
    .prepare(
      `SELECT ic.character_id, c.name AS character_name
       FROM image_characters ic
       JOIN characters c ON c.id = ic.character_id
       WHERE ic.image_id = ? AND ic.status = 'confirmed' LIMIT 1`
    )
    .get(imageId) as { character_id?: number; character_name?: string } | undefined;

  return {
    characterId: charRow?.character_id ? Number(charRow.character_id) : null,
    characterName: charRow?.character_name || null,
  };
}
