import React from 'react';
import type { CivitaiMyUploadModelItem } from '../../../shared/apiTypes.ts';
import type {
  CivitaiBaseModelType,
  CivitaiCheckpointType,
  CivitaiCommercialUseOption,
  CivitaiModelCategoryOption,
  CivitaiModelType,
  CivitaiModelUploadMode,
} from '../../../shared/civitaiUploadTypes.ts';
import type { CivitaiUsageAccessFieldsState } from './CivitaiUsageAccessFields.tsx';
import { CivitaiModelLicensingFields } from './CivitaiModelLicensingFields.tsx';
import { CivitaiModelVersionFields } from './CivitaiModelVersionFields.tsx';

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

const INPUT_CLASS =
  'w-full px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-indigo-500 focus:outline-none text-xs text-zinc-100 placeholder:text-zinc-500 disabled:opacity-50';

function formatCategoryLabel(name: string): string {
  return name.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/**
 * Renders Model Metadata, Primary Category, Content Flags, Licensing,
 * and Version Training / Usage & Access Controls for Civitai model uploads.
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
              className={INPUT_CLASS}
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
              className={`${INPUT_CLASS} font-mono`}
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
                className={INPUT_CLASS}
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
                className={INPUT_CLASS}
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
                  className={INPUT_CLASS}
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
                className={INPUT_CLASS}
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
                className={INPUT_CLASS}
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

          <CivitaiModelLicensingFields
            form={form}
            commercialUseOptions={commercialUseOptions}
            disabled={disabled}
            onPatch={onPatch}
          />
        </div>
      )}

      {/* Version Details (All modes) */}
      <CivitaiModelVersionFields
        mode={mode}
        form={form}
        baseModels={baseModels}
        baseModelTypes={baseModelTypes}
        attestationRequiredBaseModels={attestationRequiredBaseModels}
        inputClass={INPUT_CLASS}
        disabled={disabled}
        onPatch={onPatch}
      />
    </div>
  );
};
