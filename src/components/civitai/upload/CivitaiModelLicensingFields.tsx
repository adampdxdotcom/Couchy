import React from 'react';
import type { CivitaiCommercialUseOption } from '../../../shared/civitaiUploadTypes.ts';
import type { CivitaiUploadFormFieldsState } from './CivitaiModelDetailsFields.tsx';

interface CivitaiModelLicensingFieldsProps {
  form: Pick<
    CivitaiUploadFormFieldsState,
    'allowNoCredit' | 'allowCommercialUse' | 'allowDerivatives' | 'allowDifferentLicense'
  >;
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

/**
 * Renders Civitai model licensing controls: Commercial Use permissions
 * (with Allow all / None shortcuts) plus Credit & Merges checkboxes.
 */
export const CivitaiModelLicensingFields: React.FC<CivitaiModelLicensingFieldsProps> = ({
  form,
  commercialUseOptions,
  disabled = false,
  onPatch,
}) => {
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

  return (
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
                  allowDifferentLicense: e.target.checked ? form.allowDifferentLicense : false,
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
  );
};
