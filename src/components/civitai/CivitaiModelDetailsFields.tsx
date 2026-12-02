import React from 'react';
import { ShieldAlert } from 'lucide-react';
import type { CivitaiMyUploadModelItem } from '../../shared/apiTypes.ts';
import type {
  CivitaiCommercialUseOption,
  CivitaiModelUploadMode,
} from '../../shared/civitaiUploadTypes.ts';

export interface CivitaiUploadFormFieldsState {
  existingCivitaiModelId: string;
  modelName: string;
  modelType: 'LORA' | 'LoCon' | 'DoRA';
  modelDescription: string;
  tagsText: string;
  nsfw: boolean;
  sfwOnly: boolean;
  poi: boolean;
  minor: boolean;
  allowNoCredit: boolean;
  allowCommercialUse: CivitaiCommercialUseOption[];
  allowDerivatives: boolean;
  allowDifferentLicense: boolean;
  versionName: string;
  baseModel: string;
  versionDescription: string;
  trainedWordsText: string;
  stepsText: string;
  clipSkipText: string;
  confirmBaseModelAttestation: boolean;
}

interface CivitaiModelDetailsFieldsProps {
  mode: CivitaiModelUploadMode;
  form: CivitaiUploadFormFieldsState;
  existingModels: CivitaiMyUploadModelItem[];
  baseModels: string[];
  attestationRequiredBaseModels: string[];
  commercialUseOptions: CivitaiCommercialUseOption[];
  disabled?: boolean;
  onPatch: (patch: Partial<CivitaiUploadFormFieldsState>) => void;
}

const COMMERCIAL_USE_LABELS: Record<CivitaiCommercialUseOption, string> = {
  None: 'None',
  Image: 'Sell generated images',
  RentCivit: 'Use on Civitai gen',
  Rent: 'Use on gen services',
  Sell: 'Sell model or merges',
};

/**
 * Renders the single-page Model Metadata, Licensing, Content Flags, and Version Metadata
 * inputs for both New Model and Add New Version upload flows.
 */
export const CivitaiModelDetailsFields: React.FC<CivitaiModelDetailsFieldsProps> = ({
  mode,
  form,
  existingModels,
  baseModels,
  attestationRequiredBaseModels,
  commercialUseOptions,
  disabled = false,
  onPatch,
}) => {
  const needsAttestation = attestationRequiredBaseModels.includes(form.baseModel);

  const toggleCommercialOption = (option: CivitaiCommercialUseOption) => {
    if (disabled) return;
    if (option === 'None') {
      onPatch({ allowCommercialUse: ['None'] });
      return;
    }
    const withoutNone = form.allowCommercialUse.filter((item) => item !== 'None');
    const exists = withoutNone.includes(option);
    const next = exists
      ? withoutNone.filter((item) => item !== option)
      : [...withoutNone, option];
    onPatch({ allowCommercialUse: next.length > 0 ? next : ['None'] });
  };

  const inputClass =
    'w-full px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-indigo-500 focus:outline-none text-xs text-zinc-100 placeholder:text-zinc-500 disabled:opacity-50';

  return (
    <div className="space-y-4">
      {/* Existing Civitai Model Picker (New Version mode) */}
      {mode === 'new_version' && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-3 border-t border-zinc-800/80">
          <div className="md:col-span-2">
            <label className="block text-[11px] font-medium text-zinc-300 mb-1">
              Target Civitai Model <span className="text-rose-400">*</span>
            </label>
            <select
              disabled={disabled}
              value={form.existingCivitaiModelId}
              onChange={(e) => onPatch({ existingCivitaiModelId: e.target.value })}
              className={inputClass}
            >
              <option value="">Select one of your Civitai models…</option>
              {existingModels.map((m) => (
                <option key={m.civitaiId} value={String(m.civitaiId)}>
                  {m.name} (#{m.civitaiId} · {m.type})
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-[11px] font-medium text-zinc-300 mb-1">
              Or Model ID
            </label>
            <input
              type="text"
              inputMode="numeric"
              disabled={disabled}
              value={form.existingCivitaiModelId}
              onChange={(e) =>
                onPatch({ existingCivitaiModelId: e.target.value.replace(/[^\d]/g, '') })
              }
              placeholder="e.g. 1234567"
              className={`${inputClass} font-mono`}
            />
          </div>
        </div>
      )}

      {/* Model Details (New Model and Edit Existing modes) */}
      {(mode === 'new_model' || mode === 'edit_existing') && (
        <div className="space-y-3 pt-3 border-t border-zinc-800/80">
          <div className="text-[11px] font-medium text-zinc-400 uppercase tracking-wider">
            Model Details
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div className="md:col-span-3">
              <label className="block text-[11px] text-zinc-300 mb-1">
                Model Name <span className="text-rose-400">*</span>
              </label>
              <input
                type="text"
                disabled={disabled}
                value={form.modelName}
                onChange={(e) => onPatch({ modelName: e.target.value })}
                placeholder="Character or style LoRA name"
                className={inputClass}
              />
            </div>

            <div>
              <label className="block text-[11px] text-zinc-300 mb-1">Model Type</label>
              <select
                disabled={disabled}
                value={form.modelType}
                onChange={(e) =>
                  onPatch({ modelType: e.target.value as 'LORA' | 'LoCon' | 'DoRA' })
                }
                className={inputClass}
              >
                <option value="LORA">LoRA</option>
                <option value="LoCon">LyCORIS / LoCon</option>
                <option value="DoRA">DoRA</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] text-zinc-300 mb-1">
                Description <span className="text-zinc-500">(optional)</span>
              </label>
              <textarea
                rows={3}
                disabled={disabled}
                value={form.modelDescription}
                onChange={(e) => onPatch({ modelDescription: e.target.value })}
                placeholder="Overview, usage tips, recommended weight…"
                className={`${inputClass} resize-y`}
              />
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-[11px] text-zinc-300 mb-1">
                  Tags <span className="text-zinc-500">(comma-separated)</span>
                </label>
                <input
                  type="text"
                  disabled={disabled}
                  value={form.tagsText}
                  onChange={(e) => onPatch({ tagsText: e.target.value })}
                  placeholder="character, portrait, photorealistic"
                  className={inputClass}
                />
              </div>

              {/* Content & safety flags */}
              <div>
                <div className="text-[11px] text-zinc-400 mb-1.5">Content Flags</div>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-zinc-300">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={disabled}
                      checked={form.nsfw}
                      onChange={(e) =>
                        onPatch({
                          nsfw: e.target.checked,
                          sfwOnly: e.target.checked ? false : form.sfwOnly,
                        })
                      }
                      className="accent-indigo-500"
                    />
                    <span>NSFW / Mature</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={disabled}
                      checked={form.sfwOnly}
                      onChange={(e) =>
                        onPatch({
                          sfwOnly: e.target.checked,
                          nsfw: e.target.checked ? false : form.nsfw,
                        })
                      }
                      className="accent-indigo-500"
                    />
                    <span>SFW Only</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={disabled}
                      checked={form.poi}
                      onChange={(e) => onPatch({ poi: e.target.checked })}
                      className="accent-indigo-500"
                    />
                    <span>Depicts real person (POI)</span>
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={disabled}
                      checked={form.minor}
                      onChange={(e) => onPatch({ minor: e.target.checked })}
                      className="accent-indigo-500"
                    />
                    <span>Depicts minor</span>
                  </label>
                </div>
              </div>
            </div>
          </div>

          {/* Permissions & Commercial Licensing */}
          <div className="pt-2 border-t border-zinc-800/60 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-zinc-400">Commercial Use Permissions</span>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-zinc-300">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={form.allowNoCredit}
                    onChange={(e) => onPatch({ allowNoCredit: e.target.checked })}
                    className="accent-indigo-500"
                  />
                  <span>Use without crediting</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={form.allowDerivatives}
                    onChange={(e) => onPatch({ allowDerivatives: e.target.checked })}
                    className="accent-indigo-500"
                  />
                  <span>Share merges</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={form.allowDifferentLicense}
                    onChange={(e) => onPatch({ allowDifferentLicense: e.target.checked })}
                    className="accent-indigo-500"
                  />
                  <span>Different permissions on merges</span>
                </label>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {commercialUseOptions.map((opt) => {
                const active = form.allowCommercialUse.includes(opt);
                return (
                  <button
                    key={opt}
                    type="button"
                    disabled={disabled}
                    onClick={() => toggleCommercialOption(opt)}
                    className={`px-2.5 py-1 rounded-md border text-[11px] transition-colors cursor-pointer ${
                      active
                        ? 'bg-indigo-600/20 border-indigo-500/60 text-indigo-200 font-medium'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {COMMERCIAL_USE_LABELS[opt] ?? opt}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Version Details (Both New Model and New Version modes) */}
      <div className="space-y-3 pt-3 border-t border-zinc-800/80">
        <div className="text-[11px] font-medium text-zinc-400 uppercase tracking-wider">
          Version Details
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
          <div>
            <label className="block text-[11px] text-zinc-300 mb-1">
              Version Name <span className="text-rose-400">*</span>
            </label>
            <input
              type="text"
              disabled={disabled}
              value={form.versionName}
              onChange={(e) => onPatch({ versionName: e.target.value })}
              placeholder="v1.0"
              className={inputClass}
            />
          </div>

          <div>
            <label className="block text-[11px] text-zinc-300 mb-1">
              Base Model <span className="text-rose-400">*</span>
            </label>
            <select
              disabled={disabled}
              value={form.baseModel}
              onChange={(e) =>
                onPatch({
                  baseModel: e.target.value,
                  confirmBaseModelAttestation: false,
                })
              }
              className={inputClass}
            >
              {baseModels.map((bm) => (
                <option key={bm} value={bm}>
                  {bm}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] text-zinc-300 mb-1">
              Training Steps <span className="text-zinc-500">(opt)</span>
            </label>
            <input
              type="text"
              inputMode="numeric"
              disabled={disabled}
              value={form.stepsText}
              onChange={(e) => onPatch({ stepsText: e.target.value.replace(/[^\d]/g, '') })}
              placeholder="e.g. 2400"
              className={`${inputClass} font-mono`}
            />
          </div>

          <div>
            <label className="block text-[11px] text-zinc-300 mb-1">
              Clip Skip <span className="text-zinc-500">(opt)</span>
            </label>
            <input
              type="text"
              inputMode="numeric"
              disabled={disabled}
              value={form.clipSkipText}
              onChange={(e) => onPatch({ clipSkipText: e.target.value.replace(/[^\d]/g, '') })}
              placeholder="e.g. 2"
              className={`${inputClass} font-mono`}
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] text-zinc-300 mb-1">
              Trigger Words <span className="text-zinc-500">(comma-separated)</span>
            </label>
            <input
              type="text"
              disabled={disabled}
              value={form.trainedWordsText}
              onChange={(e) => onPatch({ trainedWordsText: e.target.value })}
              placeholder="ohwx woman, custom style"
              className={inputClass}
            />
          </div>

          <div>
            <label className="block text-[11px] text-zinc-300 mb-1">
              Version Notes / Changes <span className="text-zinc-500">(optional)</span>
            </label>
            <input
              type="text"
              disabled={disabled}
              value={form.versionDescription}
              onChange={(e) => onPatch({ versionDescription: e.target.value })}
              placeholder="Training notes, recommended strength, changes…"
              className={inputClass}
            />
          </div>
        </div>

        {/* Conditional base model training-rights attestation (e.g. MiniMax H3) */}
        {needsAttestation && (
          <label className="flex items-start gap-2.5 p-3 rounded-lg bg-amber-500/10 border border-amber-500/35 text-amber-100 cursor-pointer">
            <input
              type="checkbox"
              disabled={disabled}
              checked={form.confirmBaseModelAttestation}
              onChange={(e) => onPatch({ confirmBaseModelAttestation: e.target.checked })}
              className="mt-0.5 accent-amber-500 shrink-0"
            />
            <div className="space-y-0.5 text-[11px]">
              <div className="flex items-center gap-1.5 font-medium text-amber-200">
                <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                <span>{form.baseModel} Training-Rights Attestation Required</span>
              </div>
              <p className="text-amber-200/80">
                I confirm that I hold the required rights and permissions to train and distribute this {form.baseModel} LoRA on Civitai.
              </p>
            </div>
          </label>
        )}
      </div>
    </div>
  );
};
