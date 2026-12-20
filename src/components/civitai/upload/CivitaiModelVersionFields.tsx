import React from 'react';
import { ShieldAlert } from 'lucide-react';
import type {
  CivitaiBaseModelType,
  CivitaiModelUploadMode,
} from '../../../shared/civitaiUploadTypes.ts';
import { CivitaiUsageAccessFields } from './CivitaiUsageAccessFields.tsx';
import type { CivitaiUploadFormFieldsState } from './CivitaiModelDetailsFields.tsx';

interface CivitaiModelVersionFieldsProps {
  mode: CivitaiModelUploadMode;
  form: CivitaiUploadFormFieldsState;
  baseModels: string[];
  baseModelTypes: CivitaiBaseModelType[];
  attestationRequiredBaseModels: string[];
  inputClass: string;
  disabled?: boolean;
  onPatch: (patch: Partial<CivitaiUploadFormFieldsState>) => void;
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
 * Renders Version Details: version name, base model, training parameters,
 * recommended strengths, trigger words, usage/access controls, and base-model attestation.
 */
export const CivitaiModelVersionFields: React.FC<CivitaiModelVersionFieldsProps> = ({
  mode,
  form,
  baseModels,
  baseModelTypes,
  attestationRequiredBaseModels,
  inputClass,
  disabled = false,
  onPatch,
}) => {
  const needsAttestation = attestationRequiredBaseModels.includes(form.baseModel);

  return (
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
  );
};
