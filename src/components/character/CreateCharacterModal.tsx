import React, { useRef, useState } from 'react';
import { Camera } from 'lucide-react';
import { api } from '../../api/client.ts';
import type { LoraExplorerItem } from '../../shared/types.ts';
import { CharacterLoraSearchSelect } from './CharacterLoraSearchSelect.tsx';
import { getErrorMessage } from '../../shared/errorUtils.ts';

type TriggerWordHintSource = 'stored' | 'header' | 'filename' | 'checking' | 'manual' | 'none';

interface CreateCharacterModalProps {
  isOpen: boolean;
  loras?: LoraExplorerItem[];
  onClose: () => void;
  onSubmit: (data: {
    name: string;
    aliases: string[];
    description: string;
    physicalDescription: string;
    notes: string;
    loraName?: string;
    triggerWord?: string;
    generateHeadshot?: boolean;
  }) => Promise<void>;
}

/** Strips folder prefix and extension to derive an instant filename-stem trigger fallback. */
function deriveStemFallback(filename: string): string {
  const base = filename.replace(/\\/g, '/').split('/').pop() || filename;
  return base.replace(/\.(safetensors|ckpt|pt|pth|bin|gguf|sft)$/i, '').trim();
}

function getTriggerSourceLabel(source: TriggerWordHintSource): { text: string; tone: string } | null {
  switch (source) {
    case 'stored':
      return { text: 'Prefilled from LoRA', tone: 'text-indigo-300' };
    case 'header':
      return { text: 'Detected from LoRA header', tone: 'text-emerald-300' };
    case 'filename':
      return { text: 'Suggested from filename', tone: 'text-zinc-400' };
    case 'checking':
      return { text: 'Checking LoRA metadata…', tone: 'text-zinc-400' };
    default:
      return null;
  }
}

export const CreateCharacterModal: React.FC<CreateCharacterModalProps> = ({
  isOpen,
  loras = [],
  onClose,
  onSubmit,
}) => {
  const [name, setName] = useState('');
  const [aliases, setAliases] = useState('');
  const [loraName, setLoraName] = useState('');
  const [triggerWord, setTriggerWord] = useState('');
  const [triggerSource, setTriggerSource] = useState<TriggerWordHintSource>('none');
  const [generateHeadshot, setGenerateHeadshot] = useState(true);
  const [desc, setDesc] = useState('');
  const [physicalDesc, setPhysicalDesc] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Guards async header lookups from racing or overwriting manual trigger edits
  const triggerLookupSeqRef = useRef(0);
  const triggerEditedManuallyRef = useRef(false);

  if (!isOpen) return null;

  const resetForm = () => {
    triggerLookupSeqRef.current += 1;
    triggerEditedManuallyRef.current = false;
    setName('');
    setAliases('');
    setLoraName('');
    setTriggerWord('');
    setTriggerSource('none');
    setGenerateHeadshot(true);
    setDesc('');
    setPhysicalDesc('');
    setNotes('');
    setError(null);
  };

  const handleClose = () => {
    if (isSubmitting) return;
    resetForm();
    onClose();
  };

  const handleLoraChange = (nextFilename: string, matched: LoraExplorerItem | null) => {
    const seq = ++triggerLookupSeqRef.current;
    triggerEditedManuallyRef.current = false;
    setLoraName(nextFilename);

    if (!nextFilename) {
      setTriggerWord('');
      setTriggerSource('none');
      return;
    }

    const storedTrigger = matched?.triggerWord?.trim() || '';
    if (storedTrigger) {
      setTriggerWord(storedTrigger);
      setTriggerSource('stored');
      return;
    }

    // Fill immediately with filename stem, then inspect `.safetensors` header on the backend
    const stemFallback = deriveStemFallback(nextFilename);
    setTriggerWord(stemFallback);
    setTriggerSource('checking');

    void api
      .suggestLoraTriggerWord(nextFilename)
      .then((res) => {
        if (triggerLookupSeqRef.current !== seq || triggerEditedManuallyRef.current) return;
        if (res.triggerWord) {
          setTriggerWord(res.triggerWord);
          setTriggerSource(res.source);
        } else {
          setTriggerSource(stemFallback ? 'filename' : 'none');
        }
      })
      .catch(() => {
        if (triggerLookupSeqRef.current !== seq || triggerEditedManuallyRef.current) return;
        setTriggerSource(stemFallback ? 'filename' : 'none');
      });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || isSubmitting) return;
    setIsSubmitting(true);
    setError(null);
    try {
      await onSubmit({
        name: name.trim(),
        aliases: aliases
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        description: desc.trim(),
        physicalDescription: physicalDesc.trim(),
        notes: notes.trim(),
        ...(loraName
          ? {
              loraName,
              triggerWord: triggerWord.trim(),
              generateHeadshot,
            }
          : {}),
      });
      resetForm();
      onClose();
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Failed to create character profile.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  const sourceHint = getTriggerSourceLabel(triggerSource);
  const promptPreviewLead = triggerWord.trim() || name.trim() || 'character';

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
      <form
        onSubmit={handleSubmit}
        className="bg-zinc-900 border border-zinc-800 rounded-xl max-w-md w-full max-h-[90vh] overflow-y-auto p-6 space-y-4 text-xs"
      >
        <h3 className="text-base font-display font-semibold text-zinc-100">
          Create Character Profile
        </h3>
        {error && (
          <div className="px-3 py-2 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300">
            {error}
          </div>
        )}
        <div>
          <label className="block text-zinc-300 mb-1">Character Name *</label>
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. Elena Vance"
            className="w-full px-3 py-2 bg-zinc-950 border border-zinc-800 rounded-lg text-zinc-100"
          />
        </div>
        <div>
          <label className="block text-zinc-300 mb-1">
            Aliases / Prompt Triggers (comma-separated)
          </label>
          <input
            type="text"
            value={aliases}
            onChange={(e) => setAliases(e.target.value)}
            placeholder="e.g. elena_v, Lady Elena, Agent Vance"
            className="w-full px-3 py-2 bg-zinc-950 border border-zinc-800 rounded-lg text-zinc-100"
          />
        </div>
        <div className="space-y-2.5 p-3 rounded-lg bg-zinc-950/60 border border-zinc-800/80">
          <div>
            <label className="block text-zinc-300 mb-1">
              Character LoRA (Optional)
            </label>
            <CharacterLoraSearchSelect
              loras={loras}
              value={loraName}
              onChange={handleLoraChange}
              suggestedName={name}
              disabled={isSubmitting}
              placeholder="None — link a LoRA later"
              noneOptionLabel="None — link a LoRA later"
            />
          </div>
          {loraName && (
            <>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-zinc-300">LoRA Trigger Word</label>
                  {sourceHint && (
                    <span className={`text-[10px] ${sourceHint.tone}`}>{sourceHint.text}</span>
                  )}
                </div>
                <input
                  type="text"
                  value={triggerWord}
                  onChange={(e) => {
                    triggerEditedManuallyRef.current = true;
                    setTriggerWord(e.target.value);
                    setTriggerSource('manual');
                  }}
                  placeholder="e.g. elena_v (optional)"
                  className="w-full px-3 py-2 font-mono bg-zinc-950 border border-zinc-800 rounded-lg text-indigo-200 focus:outline-none focus:border-indigo-500"
                />
              </div>

              <div className="pt-1 border-t border-zinc-800/70 space-y-1.5">
                <button
                  type="button"
                  role="switch"
                  aria-checked={generateHeadshot}
                  disabled={isSubmitting}
                  onClick={() => setGenerateHeadshot((prev) => !prev)}
                  className="inline-flex items-center gap-2 text-xs text-zinc-200 cursor-pointer disabled:opacity-50 select-none"
                >
                  <span
                    className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors ${
                      generateHeadshot
                        ? 'bg-indigo-600 border-indigo-500'
                        : 'bg-zinc-800 border-zinc-700'
                    }`}
                  >
                    <span
                      className={`inline-block h-3 w-3 rounded-full bg-white transition-transform ${
                        generateHeadshot ? 'translate-x-3.5' : 'translate-x-0.5'
                      }`}
                    />
                  </span>
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <Camera className="w-3.5 h-3.5 text-indigo-400" />
                    <span>Generate headshot portrait</span>
                  </span>
                </button>
                {generateHeadshot && (
                  <p className="text-[10px] text-zinc-500 leading-relaxed">
                    Queues{' '}
                    <span className="font-mono text-zinc-300">
                      &ldquo;{promptPreviewLead} headshot smiling on neutral background.&rdquo;
                    </span>{' '}
                    in ComfyUI and sets the result as this character&apos;s portrait automatically.
                  </p>
                )}
              </div>
            </>
          )}
        </div>
        <div>
          <label className="block text-zinc-300 mb-1">Personality / Bio</label>
          <textarea
            rows={2}
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            placeholder="Demeanor, role, vibe, or backstory..."
            className="w-full p-2.5 bg-zinc-950 border border-zinc-800 rounded-lg text-zinc-100"
          />
        </div>
        <div>
          <label className="block text-zinc-300 mb-1">Physical Description (Optional Guide)</label>
          <textarea
            rows={2}
            value={physicalDesc}
            onChange={(e) => setPhysicalDesc(e.target.value)}
            placeholder="Hair color, eyes, skin tone, build (or auto-analyze from portrait later)..."
            className="w-full p-2.5 bg-zinc-950 border border-zinc-800 rounded-lg text-zinc-100"
          />
        </div>
        <div>
          <label className="block text-zinc-300 mb-1">Notes</label>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Recommended LoRA weights, checkpoints, or workflow notes..."
            className="w-full p-2.5 bg-zinc-950 border border-zinc-800 rounded-lg text-zinc-100"
          />
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={handleClose}
            disabled={isSubmitting}
            className="px-3.5 py-2 bg-zinc-800 text-zinc-300 rounded-lg cursor-pointer disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isSubmitting}
            className="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white font-medium rounded-lg cursor-pointer"
          >
            {isSubmitting ? 'Creating...' : 'Create Profile'}
          </button>
        </div>
      </form>
    </div>
  );
};
