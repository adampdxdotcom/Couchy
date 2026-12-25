import { db } from '../../db.ts';
import {
  extractLoraCheckBlock,
  normalizeLoraMatchKey,
  sanitizeAgentPrompt,
} from './llmPromptUtils.ts';

export interface CandidateLoraRow {
  name: string;
  filename: string;
  lora_category: string;
  nickname: string | null;
  llm_description: string;
}

export interface CandidatePresetRow {
  id: number;
  name: string;
  nickname: string;
  agent_description: string;
  checkpoint_name: string | null;
}

export function getCandidateHandle(c: { nickname: string | null; name: string }): string {
  return (c.nickname || '').trim().replace(/^@+/, '') || c.name.trim();
}

/**
 * Loads mention-enabled non-character LoRAs and documented LoRA presets available to the LLM agent.
 */
export function loadAgentCatalog() {
  const candidateRows = db
    .prepare(
      `SELECT m.name, m.filename, m.lora_category, m.nickname, m.llm_description
       FROM models m
       WHERE m.model_type = 'lora'
         AND m.mention_enabled = 1
         AND COALESCE(m.is_installed, 0) = 1
         AND COALESCE(m.is_hidden, 0) = 0
         AND TRIM(COALESCE(m.llm_description, '')) != ''
         AND LOWER(COALESCE(m.lora_category, 'unclassified')) != 'character'
         AND NOT EXISTS (
           SELECT 1 FROM character_loras cl WHERE LOWER(cl.lora_name) = LOWER(m.filename)
         )
       ORDER BY LOWER(COALESCE(NULLIF(TRIM(m.nickname), ''), m.name)) ASC`
    )
    .all() as CandidateLoraRow[];

  const presetRows = db
    .prepare(
      `SELECT id, name, nickname, agent_description, checkpoint_name
       FROM lora_presets
       WHERE TRIM(COALESCE(agent_description, '')) != ''
       ORDER BY LOWER(name) ASC`
    )
    .all() as CandidatePresetRow[];

  const presetItemRows =
    presetRows.length > 0
      ? (db
          .prepare(
            `SELECT preset_id, lora_name, model_strength
             FROM lora_preset_items
             ORDER BY preset_id ASC, sort_order ASC, id ASC`
          )
          .all() as Array<{ preset_id: number; lora_name: string; model_strength: number }>)
      : [];

  const presetItemsMap = new Map<number, string[]>();
  for (const pi of presetItemRows) {
    const label = `${pi.lora_name.replace(/\.(safetensors|pt|ckpt)$/i, '')}@${Number(pi.model_strength).toFixed(2)}x`;
    const list = presetItemsMap.get(pi.preset_id) || [];
    list.push(label);
    presetItemsMap.set(pi.preset_id, list);
  }

  return { candidateRows, presetRows, presetItemsMap };
}

/**
 * Parses structured XML tags (`<selected_loras>`, `<selected_preset>`, `<lora_check>`,
 * `<proposed_prompt>` / `<proposed_concept>`) and conversational reply from a raw LLM response.
 */
export function parseAgentConversationResponse(params: {
  withoutThink: string;
  availableCandidates: CandidateLoraRow[];
  presetRows: CandidatePresetRow[];
  targetBatchCount: number;
  characterNames?: string | string[];
  preserveTokens?: string[];
}): {
  reply: string;
  proposedPrompt: string | null;
  proposalKind: 'prompt' | 'concept';
  selectedLoras: string[];
  selectedPreset: { id: number; name: string; nickname: string } | null;
  loraCheck: string | null;
} {
  const {
    withoutThink,
    availableCandidates,
    presetRows,
    targetBatchCount,
    characterNames,
    preserveTokens,
  } = params;

  const selectedLoras: string[] = [];
  const loraTagMatch = withoutThink.match(/<selected_loras>([\s\S]*?)(?:<\/selected_loras>|$)/i);
  if (loraTagMatch && loraTagMatch[1]?.trim() && availableCandidates.length > 0) {
    const rawBlock = loraTagMatch[1].trim();
    let tokens: string[] = [];
    try {
      const parsed = JSON.parse(rawBlock);
      if (Array.isArray(parsed)) {
        tokens = parsed.map((v) => String(v));
      }
    } catch {
      tokens = rawBlock
        .replace(/^\[|\]$/g, '')
        .split(/[,\n]+/)
        .map((t) => t.replace(/^["'\s-]+|["'\s]+$/g, ''))
        .filter(Boolean);
    }

    const seenFiles = new Set<string>();
    for (const token of tokens) {
      if (selectedLoras.length >= 3) break;
      const cleanKey = normalizeLoraMatchKey(token);
      if (!cleanKey) continue;
      const matched = availableCandidates.find((c) => {
        const fileKey = normalizeLoraMatchKey(c.filename);
        const nameKey = normalizeLoraMatchKey(c.name);
        const nickKey = c.nickname ? normalizeLoraMatchKey(c.nickname) : '';
        return cleanKey === fileKey || cleanKey === nameKey || (nickKey && cleanKey === nickKey);
      });
      if (matched && !seenFiles.has(matched.filename)) {
        seenFiles.add(matched.filename);
        selectedLoras.push(matched.filename);
      }
    }
  }

  let selectedPreset: { id: number; name: string; nickname: string } | null = null;
  const presetTagMatch = withoutThink.match(/<selected_preset>([\s\S]*?)(?:<\/selected_preset>|$)/i);
  if (presetTagMatch && presetTagMatch[1]?.trim() && presetRows.length > 0) {
    let rawPreset = presetTagMatch[1].trim();
    try {
      const parsed = JSON.parse(rawPreset);
      if (typeof parsed === 'string') rawPreset = parsed;
      else if (Array.isArray(parsed) && parsed[0]) rawPreset = String(parsed[0]);
    } catch {
      // Treat as raw handle string
    }
    const cleanPresetKey = rawPreset.replace(/^["'\s@]+|["'\s]+$/g, '').toLowerCase();
    if (cleanPresetKey) {
      const matchedPreset = presetRows.find(
        (p) =>
          (p.nickname && p.nickname.trim().replace(/^@+/, '').toLowerCase() === cleanPresetKey) ||
          p.name.trim().toLowerCase() === cleanPresetKey
      );
      if (matchedPreset) {
        selectedPreset = {
          id: matchedPreset.id,
          name: matchedPreset.name,
          nickname: matchedPreset.nickname || '',
        };
      }
    }
  }

  const loraCheck = extractLoraCheckBlock(withoutThink);

  const cleanedContent = withoutThink
    .replace(/<selected_loras>[\s\S]*?(?:<\/selected_loras>|$)/gi, '')
    .replace(/<selected_preset>[\s\S]*?(?:<\/selected_preset>|$)/gi, '')
    .replace(
      /<lora_check>[\s\S]*?(?:<\/lora_check>|(?=<proposed_prompt>)|(?=<proposed_concept>)|$)/gi,
      ''
    )
    .trim();

  let proposedPrompt: string | null = null;
  let proposalKind: 'prompt' | 'concept' = targetBatchCount > 1 ? 'concept' : 'prompt';
  let replyText = cleanedContent;

  const conceptMatch = cleanedContent.match(/<proposed_concept>([\s\S]*?)(?:<\/proposed_concept>|$)/i);
  const promptMatch = cleanedContent.match(/<proposed_prompt>([\s\S]*?)(?:<\/proposed_prompt>|$)/i);

  if (conceptMatch && conceptMatch[1]?.trim()) {
    proposalKind = 'concept';
    proposedPrompt = sanitizeAgentPrompt(
      conceptMatch[1].replace(/^["']|["']$/g, '').trim(),
      characterNames,
      preserveTokens
    );
    replyText = cleanedContent
      .replace(/<proposed_concept>[\s\S]*?(?:<\/proposed_concept>|$)/gi, '')
      .replace(/<proposed_prompt>[\s\S]*?(?:<\/proposed_prompt>|$)/gi, '')
      .trim();
  } else if (promptMatch && promptMatch[1]?.trim()) {
    proposalKind = targetBatchCount > 1 ? 'concept' : 'prompt';
    proposedPrompt = sanitizeAgentPrompt(
      promptMatch[1].replace(/^["']|["']$/g, '').trim(),
      characterNames,
      preserveTokens
    );
    replyText = cleanedContent
      .replace(/<proposed_prompt>[\s\S]*?(?:<\/proposed_prompt>|$)/gi, '')
      .trim();
  } else {
    const fenceMatch = cleanedContent.match(/```(?:prompt|concept|text)?\s*([\s\S]{25,}?)```/i);
    if (fenceMatch && fenceMatch[1]?.trim()) {
      proposedPrompt = sanitizeAgentPrompt(
        fenceMatch[1].replace(/^["']|["']$/g, '').trim(),
        characterNames,
        preserveTokens
      );
      replyText = cleanedContent.replace(fenceMatch[0], '').trim();
    }
  }

  if (!replyText && proposedPrompt) {
    replyText =
      proposalKind === 'concept'
        ? 'Here is the set concept based on our conversation. You can preview/edit individual shots or expand & submit directly:'
        : 'Here is a prompt based on our conversation. You can submit it or keep chatting to refine it:';
  } else if (!replyText) {
    replyText = 'Could you share a bit more about the scene, lighting, or mood you have in mind?';
  }

  return {
    reply: replyText,
    proposedPrompt,
    proposalKind,
    selectedLoras,
    selectedPreset,
    loraCheck,
  };
}
