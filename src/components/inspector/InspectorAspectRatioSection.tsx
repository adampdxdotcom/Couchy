import React from 'react';
import { RotateCcw } from 'lucide-react';
import type { ImageRecord } from '../../shared/types.ts';
import {
  ASPECT_RATIO_PRESETS,
  formatImageAspectRatio,
  matchAspectRatioPreset,
} from '../../shared/utils.ts';

interface InspectorAspectRatioSectionProps {
  activeImage: ImageRecord;
  selectedAspectRatio: string;
  onChangeAspectRatio: (nextRatio: string) => void;
}

/**
 * Displays Couchy's 8 standard aspect ratio presets below Generation Parameters,
 * highlighting the active image's detected ratio and allowing reselection for Run Workflow.
 */
export const InspectorAspectRatioSection: React.FC<InspectorAspectRatioSectionProps> = ({
  activeImage,
  selectedAspectRatio,
  onChangeAspectRatio,
}) => {
  const originalPreset = matchAspectRatioPreset(activeImage.width, activeImage.height) || '';
  const detectedLabel = formatImageAspectRatio(activeImage.width, activeImage.height);
  const canEdit = Boolean(
    !activeImage.isUploadedReference && (activeImage.hasVisualWorkflow || activeImage.hasApiWorkflow)
  );
  const isModified = canEdit && selectedAspectRatio !== originalPreset;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h4 className="font-display font-semibold text-zinc-200 uppercase tracking-wider">
            Aspect Ratio
          </h4>
          {isModified && (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 font-medium">
              Edited
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {detectedLabel && (
            <span
              className="text-[11px] font-mono tabular-nums text-zinc-400"
              title={`Image dimensions: ${activeImage.width}×${activeImage.height}`}
            >
              {originalPreset ? detectedLabel : `Current: ${detectedLabel}`}
            </span>
          )}
          {isModified && (
            <button
              type="button"
              onClick={() => onChangeAspectRatio(originalPreset)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-zinc-400 hover:text-zinc-200 text-[11px] cursor-pointer transition-colors"
              title="Reset Aspect Ratio to original image dimensions"
            >
              <RotateCcw className="w-3 h-3" />
              <span>Reset</span>
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-4 gap-2 font-mono tabular-nums">
        {ASPECT_RATIO_PRESETS.map((preset) => {
          const isActive = selectedAspectRatio === preset.value;
          const isOriginal = originalPreset === preset.value;
          return (
            <button
              key={preset.value}
              type="button"
              disabled={!canEdit}
              onClick={() => onChangeAspectRatio(preset.value)}
              title={
                canEdit
                  ? `${preset.value}${isOriginal ? ' (current image ratio)' : ' — select for Run Workflow'}`
                  : `${preset.value}${isOriginal ? ' (current image ratio)' : ''}`
              }
              className={`px-2 py-2 rounded-lg border text-xs font-medium transition-colors ${
                isActive
                  ? 'bg-indigo-500/20 border-indigo-400 text-indigo-200'
                  : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:border-zinc-600 hover:text-zinc-100'
              } ${canEdit ? 'cursor-pointer' : 'cursor-default opacity-75 hover:border-zinc-800'}`}
            >
              {preset.shortRatio}
            </button>
          );
        })}
      </div>
    </div>
  );
};
