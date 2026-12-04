import React from 'react';
import { AtSign } from 'lucide-react';
import { api } from '../../api/client.ts';
import type { LoraExplorerItem } from '../../shared/types.ts';

export type LoraMentionConfigPatch = {
  name?: string;
  mentionEnabled?: boolean;
  nickname?: string | null;
  defaultModelStrength?: number;
  defaultClipStrength?: number;
  triggerWord?: string | null;
  llmDescription?: string | null;
};

interface LoraMentionSettingsCardProps {
  lora: LoraExplorerItem;
  onUpdateMentionConfig: (loraName: string, payload: LoraMentionConfigPatch) => Promise<void>;
  onRefresh: () => Promise<void>;
  onPushToast?: (text: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
}

/**
 * Configures Quick Gen @mention eligibility, nickname, default Model/CLIP strengths,
 * trigger words, Conversation Agent description, and personal user notes for a LoRA.
 */
export const LoraMentionSettingsCard: React.FC<LoraMentionSettingsCardProps> = ({
  lora,
  onUpdateMentionConfig,
  onRefresh,
  onPushToast,
}) => {
  const hasRecommendedDiff =
    lora.recommendedWeight !== null &&
    lora.recommendedWeight !== undefined &&
    Math.abs((lora.defaultModelStrength ?? 1.0) - lora.recommendedWeight) > 0.01;

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-6 space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-amber-500/10 border border-amber-500/30 flex items-center justify-center text-amber-400">
            <AtSign className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-display font-semibold text-zinc-100">
              Quick Gen @Mention & Activation Settings
            </h2>
            <p className="text-xs text-zinc-400">
              Configure nickname, activation trigger words, default strengths, and Agent notes.
            </p>
          </div>
        </div>

        <div
          className={`flex items-center gap-2.5 select-none ${
            !lora.isInstalled ? 'opacity-50' : ''
          }`}
          title={
            !lora.isInstalled
              ? 'Unavailable for @mention until present in ComfyUI models folder'
              : undefined
          }
        >
          <input
            type="checkbox"
            disabled={!lora.isInstalled}
            checked={Boolean(lora.mentionEnabled)}
            onChange={(e) =>
              onUpdateMentionConfig(lora.filename, {
                mentionEnabled: e.target.checked,
              })
            }
            aria-label={`Include ${lora.name} in @Mention Menu`}
            className={`w-4 h-4 rounded border-zinc-700 bg-zinc-950 text-indigo-600 focus:ring-indigo-500 focus:ring-offset-zinc-900 ${
              lora.isInstalled ? 'cursor-pointer' : 'cursor-not-allowed'
            }`}
          />
          <span className="text-xs font-medium text-zinc-200">Include in @Mention Menu</span>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2 border-t border-zinc-800/80">
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-zinc-300">LoRA Nickname</label>
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500 font-mono text-xs">
              @
            </span>
            <input
              key={`${lora.filename}-nickname-${lora.nickname || ''}`}
              type="text"
              defaultValue={lora.nickname || ''}
              placeholder="e.g. cyberpunk, retro, watercolor"
              onBlur={(e) => {
                const clean = e.target.value.trim().replace(/^@+/, '');
                if (clean !== (lora.nickname || '')) {
                  onUpdateMentionConfig(lora.filename, { nickname: clean });
                }
              }}
              className="w-full pl-7 pr-3 py-1.5 bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-lg text-xs font-mono text-zinc-100 placeholder-zinc-600 focus:outline-none"
            />
          </div>
          <p className="text-[11px] text-zinc-500">
            Type this token after <span className="font-mono text-zinc-400">@</span> in Quick Gen.
          </p>
        </div>

        <div className="space-y-1.5">
          <div className="flex justify-between items-center text-xs">
            <label className="font-medium text-zinc-300">Default Model Strength</label>
            <span className="font-mono text-amber-300 tabular-nums">
              {(lora.defaultModelStrength ?? 1.0).toFixed(2)}x
            </span>
          </div>
          <input
            key={`${lora.filename}-model-str-${lora.defaultModelStrength ?? 1.0}`}
            type="number"
            min="-10.0"
            max="10.0"
            step="0.05"
            defaultValue={lora.defaultModelStrength ?? 1.0}
            onBlur={(e) => {
              const val = parseFloat(e.target.value);
              if (!Number.isNaN(val) && val !== lora.defaultModelStrength) {
                onUpdateMentionConfig(lora.filename, { defaultModelStrength: val });
              }
            }}
            className="w-full px-3 py-1.5 bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-lg text-xs font-mono text-zinc-100 focus:outline-none"
          />
          <div className="flex items-center justify-between text-[11px] text-zinc-500">
            <span>Range -10.0 to +10.0</span>
            {lora.recommendedWeight !== null && lora.recommendedWeight !== undefined && (
              <span className="font-mono text-indigo-300">
                Rec: {lora.recommendedWeight.toFixed(2)}x
                {hasRecommendedDiff && (
                  <button
                    type="button"
                    onClick={() =>
                      onUpdateMentionConfig(lora.filename, {
                        defaultModelStrength: lora.recommendedWeight!,
                      })
                    }
                    className="ml-1.5 text-indigo-400 hover:text-indigo-200 underline cursor-pointer"
                  >
                    Apply
                  </button>
                )}
              </span>
            )}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex justify-between items-center text-xs">
            <label className="font-medium text-zinc-300">Default CLIP Strength</label>
            <span className="font-mono text-amber-300 tabular-nums">
              {(lora.defaultClipStrength ?? 1.0).toFixed(2)}x
            </span>
          </div>
          <input
            key={`${lora.filename}-clip-str-${lora.defaultClipStrength ?? 1.0}`}
            type="number"
            min="-10.0"
            max="10.0"
            step="0.05"
            defaultValue={lora.defaultClipStrength ?? 1.0}
            onBlur={(e) => {
              const val = parseFloat(e.target.value);
              if (!Number.isNaN(val) && val !== lora.defaultClipStrength) {
                onUpdateMentionConfig(lora.filename, { defaultClipStrength: val });
              }
            }}
            className="w-full px-3 py-1.5 bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-lg text-xs font-mono text-zinc-100 focus:outline-none"
          />
          <p className="text-[11px] text-zinc-500">CLIP conditioning weight (-10.0 to +10.0).</p>
        </div>
      </div>

      {/* Trigger Words, Agent Description, and Personal User Notes */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-3 border-t border-zinc-800/60">
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-zinc-300">Trigger Word(s)</label>
          <input
            key={`${lora.filename}-trigger-${lora.triggerWord || ''}`}
            type="text"
            defaultValue={lora.triggerWord || ''}
            placeholder="e.g. cyber_glow, rim light"
            onBlur={(e) => {
              const clean = e.target.value.trim();
              if (clean !== (lora.triggerWord || '')) {
                onUpdateMentionConfig(lora.filename, { triggerWord: clean });
              }
            }}
            className="w-full px-3 py-1.5 bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-lg text-xs font-mono text-zinc-100 placeholder-zinc-600 focus:outline-none"
          />
          <p className="text-[11px] text-zinc-500">
            Auto-filled from Civitai only when empty; always preserved once edited.
          </p>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label className="text-xs font-medium text-zinc-300">
              Agent Description (Conversation Mode)
            </label>
            {(lora.loraCategory === 'character' || lora.characters.length > 0) && (
              <span className="text-[10px] font-medium text-amber-400">Locked character</span>
            )}
          </div>
          <textarea
            key={`${lora.filename}-llm-desc-${lora.llmDescription || ''}`}
            rows={2}
            defaultValue={lora.llmDescription || ''}
            placeholder="Describe when the Conversation Agent should pick this LoRA..."
            onBlur={(e) => {
              const clean = e.target.value.trim();
              if (clean !== (lora.llmDescription || '')) {
                onUpdateMentionConfig(lora.filename, { llmDescription: clean });
              }
            }}
            className="w-full px-3 py-1.5 bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-lg text-xs text-zinc-100 placeholder-zinc-600 focus:outline-none resize-y"
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-xs font-medium text-zinc-300">Personal User Notes</label>
          <textarea
            key={`${lora.filename}-user-notes-${lora.userNotes || ''}`}
            rows={2}
            defaultValue={lora.userNotes || ''}
            placeholder="Personal usage reminders, preferred CFG, or sampler pairing..."
            onBlur={async (e) => {
              const clean = e.target.value.trim();
              if (clean !== (lora.userNotes || '')) {
                await api.classifyLora(lora.filename, lora.loraCategory, clean);
                await onRefresh();
                onPushToast?.(`Saved personal notes for ${lora.name}`, 'success');
              }
            }}
            className="w-full px-3 py-1.5 bg-zinc-950 border border-zinc-800 focus:border-indigo-500 rounded-lg text-xs text-zinc-100 placeholder-zinc-600 focus:outline-none resize-y"
          />
        </div>
      </div>
    </div>
  );
};
