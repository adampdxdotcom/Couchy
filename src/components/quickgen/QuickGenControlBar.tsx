import React, { useMemo } from 'react';
import {
  ArrowRight,
  Bot,
  Dices,
  ImagePlus,
  Loader2,
  Plus,
  ScanFace,
  Sliders,
  X,
} from 'lucide-react';
import { ASPECT_RATIO_PRESETS } from '../../shared/utils.ts';

interface QuickGenControlBarProps {
  lmStudioOnline: boolean;
  mentionOpen: boolean;
  isInterrogating: boolean;
  modelMatchEnabled: boolean;
  isRollingRandom: boolean;
  isSubmitting: boolean;
  isChatting: boolean;
  agentEnabled: boolean;
  aspectRatio: string;
  megapixels: number;
  steps: number;
  workflowDefaultSteps: number;
  batchCount: number;
  canSubmit: boolean;
  onToggleMentions: () => void;
  onTriggerImageUpload: () => void;
  onToggleModelMatch: () => void;
  onRandomRoll: () => void;
  onToggleAgent: () => void;
  onToggleSettings: () => void;
  onSubmit: () => void;
}

/**
 * Bottom toolbar for the Quick Generation dock: mentions, image interrogation,
 * face-match toggle, Random Roll, Local LLM Agent toggle, generation settings, and submit.
 */
export const QuickGenControlBar: React.FC<QuickGenControlBarProps> = ({
  lmStudioOnline,
  mentionOpen,
  isInterrogating,
  modelMatchEnabled,
  isRollingRandom,
  isSubmitting,
  isChatting,
  agentEnabled,
  aspectRatio,
  megapixels,
  steps,
  workflowDefaultSteps,
  batchCount,
  canSubmit,
  onToggleMentions,
  onTriggerImageUpload,
  onToggleModelMatch,
  onRandomRoll,
  onToggleAgent,
  onToggleSettings,
  onSubmit,
}) => {
  const resolvedShortRatio = useMemo(() => {
    const found = ASPECT_RATIO_PRESETS.find((r) => r.value === aspectRatio);
    return found ? found.short : '2:3';
  }, [aspectRatio]);

  const formattedMpLabel = useMemo(
    () => (Number.isInteger(megapixels) ? `${megapixels}MP` : `${megapixels.toFixed(1)}MP`),
    [megapixels]
  );

  return (
    <div className="mt-2.5 pt-2 border-t border-zinc-800/60 md:border-t-0 md:pt-0 flex items-center justify-between gap-1.5 sm:gap-2 shrink-0">
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={onToggleMentions}
          className="w-8 h-8 rounded-full bg-zinc-800/90 hover:bg-zinc-700 text-zinc-300 flex items-center justify-center transition-colors cursor-pointer shrink-0"
          title="Mention a character or LoRA (@)"
        >
          {mentionOpen ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
        </button>

        <button
          type="button"
          disabled={!lmStudioOnline || isInterrogating}
          onClick={onTriggerImageUpload}
          className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors shrink-0 ${
            !lmStudioOnline
              ? 'opacity-40 cursor-not-allowed bg-zinc-800/50 text-zinc-500'
              : isInterrogating
              ? 'bg-indigo-600/30 border border-indigo-500/60 text-indigo-200 cursor-wait'
              : 'bg-zinc-800/90 hover:bg-zinc-700 text-zinc-300 cursor-pointer'
          }`}
          title={
            lmStudioOnline
              ? 'Upload or drop an image to interrogate into a prompt (auto-downscales to 1MP)'
              : 'Local LLM is offline — connect a Local LLM to interrogate images'
          }
        >
          {isInterrogating ? (
            <Loader2 className="w-4 h-4 animate-spin text-indigo-300" />
          ) : (
            <ImagePlus className="w-4 h-4" />
          )}
        </button>

        <button
          type="button"
          disabled={!lmStudioOnline || isInterrogating}
          onClick={onToggleModelMatch}
          aria-pressed={modelMatchEnabled}
          aria-label="Toggle automatic face recognition and character attachment"
          className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors shrink-0 ${
            !lmStudioOnline
              ? 'opacity-40 cursor-not-allowed bg-zinc-800/50 text-zinc-500 border border-transparent'
              : modelMatchEnabled
              ? 'bg-indigo-600/25 border border-indigo-500/60 text-indigo-200 cursor-pointer'
              : 'bg-zinc-800/90 hover:bg-zinc-700 text-zinc-300 border border-transparent cursor-pointer'
          }`}
          title={
            lmStudioOnline
              ? 'Automatic character recognition: if no character is selected when you paste or upload an image, scan faces and auto-attach the closest matching character'
              : 'Local LLM is offline — connect a Local LLM to use automatic face recognition'
          }
        >
          <ScanFace className="w-4 h-4 shrink-0" />
        </button>

        <button
          type="button"
          disabled={isRollingRandom || isSubmitting || isChatting}
          onClick={onRandomRoll}
          aria-label="Random Roll generation"
          className={`w-8 h-8 rounded-full flex items-center justify-center transition-colors shrink-0 ${
            isRollingRandom
              ? 'bg-indigo-600/30 border border-indigo-500/60 text-indigo-200 cursor-wait'
              : isSubmitting || isChatting
              ? 'opacity-40 cursor-not-allowed bg-zinc-800/50 text-zinc-500'
              : 'bg-zinc-800/90 hover:bg-zinc-700 text-zinc-300 cursor-pointer'
          }`}
          title="Random Roll: pick a character (or use your attached character), compatible model, style LoRAs & tags and submit immediately (honors xN count)"
        >
          {isRollingRandom ? (
            <Loader2 className="w-4 h-4 animate-spin text-indigo-300" />
          ) : (
            <Dices className="w-4 h-4" />
          )}
        </button>

        <button
          type="button"
          disabled={!lmStudioOnline}
          onClick={onToggleAgent}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-medium transition-colors shrink-0 ${
            !lmStudioOnline
              ? 'opacity-40 cursor-not-allowed bg-zinc-800/50 text-zinc-500 border border-transparent'
              : agentEnabled
              ? 'bg-indigo-600/25 border border-indigo-500/60 text-indigo-200 cursor-pointer'
              : 'bg-zinc-800/90 hover:bg-zinc-700 text-zinc-300 border border-transparent cursor-pointer'
          }`}
          title={
            lmStudioOnline
              ? 'Toggle Local LLM Agent to brainstorm prompts (or expand into x2–x8 themed set shots)'
              : 'Local LLM is offline — start your Local LLM server or check connection in System settings'
          }
        >
          <Bot className="w-3.5 h-3.5" />
          <span>Agent</span>
        </button>
      </div>

      <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
        <button
          type="button"
          onClick={onToggleSettings}
          className="inline-flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-3 py-1.5 rounded-full bg-zinc-800/90 hover:bg-zinc-700/90 text-zinc-200 text-xs font-medium transition-colors cursor-pointer min-w-0 truncate"
          title="Configure Aspect Ratio, Resolution (MP) & Number of Generations"
        >
          <Sliders className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
          <span className="inline-flex items-center gap-1 font-mono text-zinc-300 shrink-0">
            <span className="inline-block w-2 h-3 border border-zinc-400 rounded-[2px]" />
            <span>{resolvedShortRatio}</span>
          </span>
          <span
            className={`font-mono shrink-0 ${
              megapixels > 3.0 ? 'text-amber-300' : 'text-indigo-300'
            }`}
          >
            {formattedMpLabel}
          </span>
          {steps !== workflowDefaultSteps && (
            <span className="font-mono text-emerald-300 shrink-0 tabular-nums">{steps} steps</span>
          )}
          <span className="font-mono text-zinc-100 shrink-0">x{batchCount}</span>
        </button>

        <button
          type="button"
          onClick={onSubmit}
          disabled={!canSubmit || isSubmitting || isChatting}
          className="w-8 h-8 rounded-full bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 disabled:hover:bg-zinc-800 disabled:bg-zinc-800 text-white flex items-center justify-center transition-colors cursor-pointer shrink-0 shadow-sm"
          title={agentEnabled ? 'Send message to Agent' : 'Submit quick generation'}
        >
          {isSubmitting || isChatting ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <ArrowRight className="w-4 h-4" />
          )}
        </button>
      </div>
    </div>
  );
};
