import React from 'react';
import { ShieldAlert } from 'lucide-react';
import type { CivitaiMyUploadModelItem } from '../../../shared/apiTypes.ts';
import type {
  CivitaiBaseModelType,
  CivitaiCheckpointType,
  CivitaiCommercialUseOption,
  CivitaiModelCategoryOption,
  CivitaiModelType,
  CivitaiModelUploadMode,
} from '../../../shared/civitaiUploadTypes.ts';
import {
  CivitaiUsageAccessFields,
  type CivitaiUsageAccessFieldsState,
} from './CivitaiUsageAccessFields.tsx';

export interface CivitaiUploadFormFieldsState extends CivitaiUsageAccessFieldsState {
  existingCivitaiModelId: string;
  modelName: string;
  modelType: CivitaiModelType;
  checkpointType: CivitaiCheckpointType | '';
  primaryCategory: string;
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
  baseModelType: CivitaiBaseModelType | '';
  versionDescription: string;
  trainedWordsText: string;
  epochsText: string;
  stepsText: string;
  clipSkipText: string;
  strengthText: string;
  minStrengthText: string;
  maxStrengthText: string;
  confirmBaseModelAttestation: boolean;
}

interface CivitaiModelDetailsFieldsProps {
  mode: CivitaiModelUploadMode;
  form: CivitaiUploadFormFieldsState;
  existingModels: CivitaiMyUploadModelItem[];
  modelTypes: CivitaiModelType[];
  modelCategories: CivitaiModelCategoryOption[];
  baseModels: string[];
  baseModelTypes: CivitaiBaseModelType[];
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
  Sell: 'Sell model',
  SellMerge: 'Sell merges',
};

const MODEL_TYPE_LABELS: Partial<Record<CivitaiModelType, string>> = {
  LORA: 'LoRA',
  LoCon: 'LyCORIS / LoCon',
  DoRA: 'DoRA',
  Checkpoint: 'Checkpoint',
  TextualInversion: 'Embedding (Textual Inversion)',
  Hypernetwork: 'Hypernetwork',
  AestheticGradient: 'Aesthetic Gradient',
  Controlnet: 'ControlNet',
  Upscaler: 'Upscaler',
  MotionModule: 'Motion Module',
  VAE: 'VAE',
  TextEncoder: 'Text Encoder',
  UNet: 'UNet',
  CLIPVision: 'CLIP Vision',
  Poses: 'Poses',
  Wildcards: 'Wildcards',
  Workflows: 'Workflows',
  ComfyWorkflows: 'ComfyUI Workflows',
  Detection: 'Detection',
  VisionLanguage: 'Vision Language',
  CLIP: 'CLIP',
  LLM: 'LLM',
  Other: 'Other',
};

function formatCategoryLabel(name: string): string {
  return name.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/** Allows signed decimals (e.g. -1, 0.8, 1.25) while typing into strength inputs. */
function sanitizeDecimalInput(raw: string): string {
  const cleaned = raw.replace(/[^0-9.-]/g, '');
  const sign = cleaned.startsWith('-') ? '-' : '';
  const body = cleaned.slice(sign ? 1 : 0).replace(/-/g, '');
  const parts = body.split('.');
  return sign + (parts.length > 1 ? `${parts[0]}.${parts.slice(1).join('')}` : parts[0]);
}

/**
 * Renders Model Metadata, Primary Category, Licensing, Content Flags, Version Training
 * Parameters (Epochs, Steps, Clip Skip, Recommended Strength), and Usage & Access Controls.
 */
export const CivitaiModelDetailsFields: React.FC<CivitaiModelDetailsFieldsProps> = ({
  mode,
  form,
  existingModels,
  modelTypes,
  modelCategories,
  baseModels,
  baseModelTypes,
  attestationRequiredBaseModels,
  commercialUseOptions,
  disabled = false,
  onPatch,
}) => {
  const needsAttestation = attestationRequiredBaseModels.includes(form.baseModel);

  const selectableCommercialOptions = commercialUseOptions.filter((opt) => opt !== 'None');
  const activeCommercialCount = selectableCommercialOptions.filter((opt) =>
    form.allowCommercialUse.includes(opt)
  ).length;
  const allCommercialSelected =
    selectableCommercialOptions.length > 0 &&
    activeCommercialCount === selectableCommercialOptions.length;
  const noCommercialSelected = activeCommercialCount === 0;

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

  const categoryOptions =
    form.primaryCategory &&
    !modelCategories.some((c) => c.name.toLowerCase() === form.primaryCategory.toLowerCase())
      ? [{ name: form.primaryCategory }, ...modelCategories]
      : modelCategories;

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

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className={form.modelType === 'Checkpoint' ? 'md:col-span-6' : 'md:col-span-8'}>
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

            <div className={form.modelType === 'Checkpoint' ? 'md:col-span-3' : 'md:col-span-4'}>
              <label className="block text-[11px] text-zinc-300 mb-1">Model Type</label>
              <select
                disabled={disabled}
                value={form.modelType}
                onChange={(e) => {
                  const nextType = e.target.value as CivitaiModelType;
                  onPatch({
                    modelType: nextType,
                    checkpointType:
                      nextType === 'Checkpoint' ? form.checkpointType || 'Trained' : '',
                  });
                }}
                className={inputClass}
              >
                {modelTypes.map((mt) => (
                  <option key={mt} value={mt}>
                    {MODEL_TYPE_LABELS[mt] ?? mt}
                  </option>
                ))}
              </select>
            </div>

            {form.modelType === 'Checkpoint' && (
              <div className="md:col-span-3">
                <label className="block text-[11px] text-zinc-300 mb-1">Checkpoint Type</label>
                <select
                  disabled={disabled}
                  value={form.checkpointType}
                  onChange={(e) =>
                    onPatch({ checkpointType: e.target.value as CivitaiCheckpointType | '' })
                  }
                  className={inputClass}
                >
                  <option value="">Unspecified</option>
                  <option value="Trained">Trained</option>
                  <option value="Merge">Merge</option>
                </select>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-start">
            <div className="md:col-span-3">
              <label className="block text-[11px] text-zinc-300 mb-1">Primary Category</label>
              <select
                disabled={disabled}
                value={form.primaryCategory}
                onChange={(e) => onPatch({ primaryCategory: e.target.value })}
                className={inputClass}
              >
                <option value="">Select category…</option>
                {categoryOptions.map((cat) => (
                  <option key={cat.name} value={cat.name}>
                    {formatCategoryLabel(cat.name)}
                  </option>
                ))}
              </select>
            </div>

            <div className="md:col-span-4">
              <label className="block text-[11px] text-zinc-300 mb-1">
                Tags <span className="text-zinc-500">(comma-separated)</span>
              </label>
              <input
                type="text"
                disabled={disabled}
                value={form.tagsText}
                onChange={(e) => onPatch({ tagsText: e.target.value })}
                placeholder="portrait, photorealistic, anime"
                className={inputClass}
              />
            </div>

            {/* Content & safety flags */}
            <div className="md:col-span-5">
              <div className="text-[11px] text-zinc-400 mb-1.5">Content Flags</div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-zinc-300">
                <label
                  className={`inline-flex items-center gap-1.5 ${
                    disabled || form.availability === 'Private'
                      ? 'opacity-50 cursor-not-allowed'
                      : 'cursor-pointer'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={disabled || form.availability === 'Private'}
                    checked={form.nsfw}
                    onChange={(e) => {
                      const nextNsfw = e.target.checked;
                      onPatch({
                        nsfw: nextNsfw,
                        ...(nextNsfw ? { sfwOnly: false, poi: false, minor: false } : {}),
                      });
                    }}
                    className="accent-indigo-500"
                  />
                  <span>NSFW / Mature</span>
                </label>
                <label
                  title={form.nsfw ? 'Locked when NSFW / Mature is enabled' : undefined}
                  className={`inline-flex items-center gap-1.5 ${
                    disabled || form.availability === 'Private' || form.nsfw
                      ? 'opacity-50 cursor-not-allowed'
                      : 'cursor-pointer'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={disabled || form.availability === 'Private' || form.nsfw}
                    checked={!form.nsfw && form.sfwOnly}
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
                <label
                  title={form.nsfw ? 'Locked when NSFW / Mature is enabled' : undefined}
                  className={`inline-flex items-center gap-1.5 ${
                    disabled || form.nsfw ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={disabled || form.nsfw}
                    checked={!form.nsfw && form.poi}
                    onChange={(e) => onPatch({ poi: e.target.checked })}
                    className="accent-indigo-500"
                  />
                  <span>Depicts real person (POI)</span>
                </label>
                <label
                  title={form.nsfw ? 'Locked when NSFW / Mature is enabled' : undefined}
                  className={`inline-flex items-center gap-1.5 ${
                    disabled || form.nsfw ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={disabled || form.nsfw}
                    checked={!form.nsfw && form.minor}
                    onChange={(e) => onPatch({ minor: e.target.checked })}
                    className="accent-indigo-500"
                  />
                  <span>Depicts minor</span>
                </label>
              </div>
            </div>
          </div>

          {/* Permissions & Commercial Licensing */}
          <div className="pt-2.5 border-t border-zinc-800/60 grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
            {/* Commercial Use checkboxes (all unchecked sends ['None']) */}
            <div className="md:col-span-7 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] text-zinc-400">Commercial Use</span>
                <div className="flex items-center gap-2 text-[11px]">
                  <button
                    type="button"
                    disabled={disabled || allCommercialSelected}
                    onClick={() =>
                      onPatch({
                        allowCommercialUse:
                          selectableCommercialOptions.length > 0
                            ? [...selectableCommercialOptions]
                            : ['None'],
                      })
                    }
                    className="text-indigo-400 hover:text-indigo-300 disabled:text-zinc-600 disabled:cursor-default cursor-pointer transition-colors"
                  >
                    Allow all
                  </button>
                  <span className="text-zinc-700" aria-hidden="true">
                    ·
                  </span>
                  <button
                    type="button"
                    disabled={disabled || noCommercialSelected}
                    onClick={() => onPatch({ allowCommercialUse: ['None'] })}
                    className="text-zinc-400 hover:text-zinc-200 disabled:text-zinc-600 disabled:cursor-default cursor-pointer transition-colors"
                  >
                    None
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-3 gap-y-1.5 text-[11px] text-zinc-300">
                {selectableCommercialOptions.map((opt) => {
                  const checked = form.allowCommercialUse.includes(opt);
                  return (
                    <label
                      key={opt}
                      className={`inline-flex items-center gap-1.5 ${
                        disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={disabled}
                        checked={checked}
                        onChange={() => toggleCommercialOption(opt)}
                        className="accent-indigo-500"
                      />
                      <span>{COMMERCIAL_USE_LABELS[opt] ?? opt}</span>
                    </label>
                  );
                })}
              </div>
            </div>

            {/* Credit & Merge checkboxes */}
            <div className="md:col-span-5 md:border-l md:border-zinc-800/60 md:pl-4 space-y-2">
              <div className="text-[11px] text-zinc-400">Credit &amp; Merges</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-3 gap-y-1.5 text-[11px] text-zinc-300">
                <label
                  className={`inline-flex items-center gap-1.5 ${
                    disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={form.allowNoCredit}
                    onChange={(e) => onPatch({ allowNoCredit: e.target.checked })}
                    className="accent-indigo-500"
                  />
                  <span>Use without crediting</span>
                </label>
                <label
                  className={`inline-flex items-center gap-1.5 ${
                    disabled ? 'opacity-50 cursor-not-allowed' : 'cursor-pointer'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={disabled}
                    checked={form.allowDerivatives}
                    onChange={(e) =>
                      onPatch({
                        allowDerivatives: e.target.checked,
                        allowDifferentLicense: e.target.checked
                          ? form.allowDifferentLicense
                          : false,
                      })
                    }
                    className="accent-indigo-500"
                  />
                  <span>Share merges</span>
                </label>
                <label
                  title={
                    !form.allowDerivatives
                      ? 'Enable "Share merges" to allow different permissions on merges'
                      : undefined
                  }
                  className={`inline-flex items-center gap-1.5 sm:col-span-2 ${
                    disabled || !form.allowDerivatives
                      ? 'opacity-50 cursor-not-allowed'
                      : 'cursor-pointer'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={disabled || !form.allowDerivatives}
                    checked={form.allowDerivatives && form.allowDifferentLicense}
                    onChange={(e) => onPatch({ allowDifferentLicense: e.target.checked })}
                    className="accent-indigo-500"
                  />
                  <span>Different permissions on merges</span>
                </label>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Version Details (All modes) */}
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
              Base Model Type <span className="text-zinc-500">(opt)</span>
            </label>
            <select
              disabled={disabled}
              value={form.baseModelType}
              onChange={(e) =>
                onPatch({ baseModelType: e.target.value as CivitaiBaseModelType | '' })
              }
              className={inputClass}
            >
              <option value="">Default</option>
              {baseModelTypes.map((bmt) => (
                <option key={bmt} value={bmt}>
                  {bmt}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[11px] text-zinc-300 mb-1">
              Epochs <span className="text-zinc-500">(opt)</span>
            </label>
            <input
              type="text"
              inputMode="numeric"
              disabled={disabled}
              value={form.epochsText}
              onChange={(e) => onPatch({ epochsText: e.target.value.replace(/[^\d]/g, '') })}
              placeholder="e.g. 10"
              className={`${inputClass} font-mono`}
            />
          </div>
        </div>

        {/* Training & Recommended Strength parameters */}
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-3">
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

          <div>
            <label className="block text-[11px] text-zinc-300 mb-1">
              Rec. Strength <span className="text-zinc-500">(opt)</span>
            </label>
            <input
              type="text"
              inputMode="decimal"
              disabled={disabled}
              value={form.strengthText}
              onChange={(e) => onPatch({ strengthText: sanitizeDecimalInput(e.target.value) })}
              placeholder="e.g. 1.0"
              className={`${inputClass} font-mono`}
            />
          </div>

          <div>
            <label className="block text-[11px] text-zinc-300 mb-1">
              Min Strength <span className="text-zinc-500">(opt)</span>
            </label>
            <input
              type="text"
              inputMode="decimal"
              disabled={disabled}
              value={form.minStrengthText}
              onChange={(e) => onPatch({ minStrengthText: sanitizeDecimalInput(e.target.value) })}
              placeholder="e.g. 0.5"
              className={`${inputClass} font-mono`}
            />
          </div>

          <div>
            <label className="block text-[11px] text-zinc-300 mb-1">
              Max Strength <span className="text-zinc-500">(opt)</span>
            </label>
            <input
              type="text"
              inputMode="decimal"
              disabled={disabled}
              value={form.maxStrengthText}
              onChange={(e) => onPatch({ maxStrengthText: sanitizeDecimalInput(e.target.value) })}
              placeholder="e.g. 1.2"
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

        {/* Usage, Visibility, Login Requirement & Optional Early Access */}
        <CivitaiUsageAccessFields
          mode={mode}
          state={form}
          disabled={disabled}
          onPatch={onPatch}
        />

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
