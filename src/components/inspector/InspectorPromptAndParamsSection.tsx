import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { DEFAULT_PILL_TYPE_SETTINGS } from '../../shared/pillSettings.ts';
import type {
  ImageLoraRecord,
  ImageRecord,
  LoraExplorerItem,
  ModelInventoryItem,
  PillTypeSettings,
} from '../../shared/types.ts';
import { copyTextToClipboard } from '../../shared/utils.ts';
import type { InspectorEditableGenParams } from './useInspectorState.ts';
import { InspectorAspectRatioSection } from './InspectorAspectRatioSection.tsx';
import { InspectorGenParamsGrid } from './InspectorGenParamsGrid.tsx';
import { InspectorLorasEditor } from './InspectorLorasEditor.tsx';

interface InspectorPositivePromptSectionProps {
  activeImage: ImageRecord;
  editablePositivePrompt: string;
  onChangeEditablePositivePrompt: (value: string) => void;
}

/**
 * Editable positive prompt box positioned directly below the Assigned Character section.
 */
export const InspectorPositivePromptSection: React.FC<
  InspectorPositivePromptSectionProps
> = ({ activeImage, editablePositivePrompt, onChangeEditablePositivePrompt }) => {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const copyPrompt = async () => {
    const ok = await copyTextToClipboard(editablePositivePrompt);
    if (!ok) return;
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    setCopied(true);
    copyTimerRef.current = window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label
          htmlFor="inspector-positive-prompt"
          className="font-display font-semibold text-zinc-200 uppercase tracking-wider"
        >
          Positive Prompt
        </label>
        <div className="flex items-center gap-2">
          {activeImage.provenance.positivePrompt && (
            <span className="text-[11px] text-zinc-400">
              Source: {activeImage.provenance.positivePrompt}
            </span>
          )}
          {editablePositivePrompt.trim().length > 0 && (
            <button
              type="button"
              onClick={() => void copyPrompt()}
              className="inline-flex items-center gap-1 text-indigo-400 hover:text-indigo-300 cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          )}
        </div>
      </div>
      <textarea
        id="inspector-positive-prompt"
        rows={7}
        value={editablePositivePrompt}
        onChange={(e) => onChangeEditablePositivePrompt(e.target.value)}
        placeholder="Edit positive prompt to send with Run Workflow..."
        className="w-full bg-zinc-950 border border-zinc-800 focus:border-indigo-500 focus:outline-none rounded-lg p-3 text-zinc-200 leading-relaxed resize-y"
      />
    </div>
  );
};

interface InspectorPromptAndParamsSectionProps {
  activeImage: ImageRecord;
  editableLoras: ImageLoraRecord[];
  onChangeEditableLoras: React.Dispatch<React.SetStateAction<ImageLoraRecord[]>>;
  editableGenParams: InspectorEditableGenParams;
  onChangeEditableGenParams: React.Dispatch<React.SetStateAction<InspectorEditableGenParams>>;
  loras?: LoraExplorerItem[];
  models?: ModelInventoryItem[];
  pillTypeSettings?: PillTypeSettings;
  onFilterByLora: (loraFilename: string) => void;
  onClose: () => void;
}

/**
 * Composes editable Generation Parameters, Aspect Ratio selector, and LoRA chain
 * applied when Run Workflow is submitted.
 */
export const InspectorPromptAndParamsSection: React.FC<
  InspectorPromptAndParamsSectionProps
> = ({
  activeImage,
  editableLoras,
  onChangeEditableLoras,
  editableGenParams,
  onChangeEditableGenParams,
  loras = [],
  models = [],
  pillTypeSettings = DEFAULT_PILL_TYPE_SETTINGS,
  onFilterByLora,
  onClose,
}) => {
  return (
    <>
      <InspectorGenParamsGrid
        activeImage={activeImage}
        editableGenParams={editableGenParams}
        onChangeEditableGenParams={onChangeEditableGenParams}
        models={models}
      />

      <InspectorAspectRatioSection
        activeImage={activeImage}
        selectedAspectRatio={editableGenParams.aspectRatio}
        onChangeAspectRatio={(nextRatio) =>
          onChangeEditableGenParams((prev) => ({
            ...prev,
            aspectRatio: nextRatio,
          }))
        }
      />

      <InspectorLorasEditor
        activeImage={activeImage}
        editableLoras={editableLoras}
        onChangeEditableLoras={onChangeEditableLoras}
        loras={loras}
        pillTypeSettings={pillTypeSettings}
        onFilterByLora={onFilterByLora}
        onClose={onClose}
      />
    </>
  );
};
