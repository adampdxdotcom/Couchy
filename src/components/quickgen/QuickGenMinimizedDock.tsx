import React from 'react';
import { ChevronUp, Dices, Loader2 } from 'lucide-react';

interface QuickGenMinimizedDockProps {
  containerRef: React.RefObject<HTMLDivElement | null>;
  isInspectorOpen: boolean;
  prompt: string;
  isRollingRandom: boolean;
  isSubmitting: boolean;
  isChatting: boolean;
  onExpand: () => void;
  onRandomRoll: () => void;
}

/**
 * Collapsed bottom dock tab showing a draft prompt preview and one-click Random Roll trigger.
 */
export const QuickGenMinimizedDock: React.FC<QuickGenMinimizedDockProps> = ({
  containerRef,
  isInspectorOpen,
  prompt,
  isRollingRandom,
  isSubmitting,
  isChatting,
  onExpand,
  onRandomRoll,
}) => {
  return (
    <div
      ref={containerRef}
      data-quickgen-root="true"
      className={`fixed left-0 right-0 w-full max-w-[100vw] md:left-1/2 md:-translate-x-1/2 md:w-[94vw] md:max-w-2xl pointer-events-none ${
        isInspectorOpen ? 'bottom-11 md:bottom-11 z-[60]' : 'bottom-0 md:bottom-5 z-40'
      }`}
    >
      <div className="flex justify-center items-end gap-1.5 px-2">
        <button
          type="button"
          onClick={onExpand}
          className="pointer-events-auto inline-flex items-center gap-1.5 px-4 py-1.5 rounded-t-xl bg-zinc-900/98 border-t border-x border-zinc-800 text-xs font-medium text-zinc-300 hover:text-white transition-colors shadow-lg cursor-pointer select-none max-w-full"
          title="Expand Generation Dock"
        >
          <ChevronUp className="w-4 h-4 text-indigo-400 shrink-0" />
          <span className="font-semibold text-zinc-200 shrink-0">Quick Gen</span>
          {prompt.trim() ? (
            <span className="text-[11px] text-zinc-400 truncate max-w-[140px] sm:max-w-[200px]">
              &ldquo;{prompt.trim()}&rdquo;
            </span>
          ) : (
            <span className="text-[10px] text-zinc-500">Tap to open</span>
          )}
        </button>

        <button
          type="button"
          disabled={isRollingRandom || isSubmitting || isChatting}
          onClick={onRandomRoll}
          aria-label="Random Roll generation"
          title="Random Roll: pick a character (or use your attached character), compatible model, style LoRAs & tags and submit immediately (honors xN count)"
          className={`pointer-events-auto inline-flex items-center justify-center px-3 py-1.5 rounded-t-xl bg-zinc-900/98 border-t border-x border-zinc-800 transition-colors shadow-lg select-none shrink-0 ${
            isRollingRandom
              ? 'text-indigo-300 cursor-wait'
              : isSubmitting || isChatting
              ? 'opacity-40 text-zinc-500 cursor-not-allowed'
              : 'text-zinc-300 hover:text-white cursor-pointer'
          }`}
        >
          {isRollingRandom ? (
            <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
          ) : (
            <Dices className="w-4 h-4 text-indigo-400" />
          )}
        </button>
      </div>
    </div>
  );
};
