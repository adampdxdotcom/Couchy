import React from 'react';
import { Lock, Sparkles } from 'lucide-react';
import type {
  CivitaiModelAvailability,
  CivitaiModelUploadMode,
  CivitaiUsageControl,
} from '../../../shared/civitaiUploadTypes.ts';

export interface CivitaiUsageAccessFieldsState {
  availability: CivitaiModelAvailability;
  usageControl: CivitaiUsageControl;
  requireAuth: boolean;
  earlyAccessEnabled: boolean;
  earlyAccessDaysText: string;
  earlyAccessDownloadPriceText: string;
  earlyAccessGenMode: 'free' | 'paid';
  earlyAccessGenPriceText: string;
  earlyAccessTrialLimitText: string;
  earlyAccessAcceptsBlueBuzz: boolean;
  earlyAccessRightsAffirmed: boolean;
}

interface CivitaiUsageAccessFieldsProps {
  mode: CivitaiModelUploadMode;
  state: CivitaiUsageAccessFieldsState;
  disabled?: boolean;
  onPatch: (patch: Partial<CivitaiUsageAccessFieldsState> & { sfwOnly?: boolean; nsfw?: boolean }) => void;
}

/**
 * Renders Civitai Usage Control (Download vs Generation-only), Login Requirement,
 * Model Visibility (Public vs Private), and optional Buzz Early Access settings.
 */
export const CivitaiUsageAccessFields: React.FC<CivitaiUsageAccessFieldsProps> = ({
  mode,
  state,
  disabled = false,
  onPatch,
}) => {
  const inputClass =
    'w-full px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 focus:border-indigo-500 focus:outline-none text-xs text-zinc-100 placeholder:text-zinc-500 disabled:opacity-50 font-mono';

  const pillClass = (active: boolean) =>
    `px-2.5 py-1 rounded-md border text-[11px] transition-colors cursor-pointer disabled:opacity-50 ${
      active
        ? 'bg-indigo-600/20 border-indigo-500/60 text-indigo-200 font-medium'
        : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
    }`;

  return (
    <div className="pt-2.5 border-t border-zinc-800/60 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-400 uppercase tracking-wider">
          <Lock className="w-3 h-3 text-zinc-400" />
          <span>Usage &amp; Access Controls</span>
        </div>

        <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer">
          <input
            type="checkbox"
            disabled={disabled}
            checked={state.earlyAccessEnabled}
            onChange={(e) => onPatch({ earlyAccessEnabled: e.target.checked })}
            className="accent-amber-500"
          />
          <Sparkles className="w-3 h-3 text-amber-400" />
          <span>Enable Early Access (Buzz)</span>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[11px]">
        {/* Usage control */}
        <div className="flex items-center gap-1.5">
          <span className="text-zinc-400">Usage:</span>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onPatch({ usageControl: 'Download' })}
            className={pillClass(state.usageControl === 'Download')}
          >
            Download &amp; Generate
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onPatch({ usageControl: 'Generation' })}
            className={pillClass(state.usageControl === 'Generation')}
          >
            On-site Generation Only
          </button>
        </div>

        {/* Model visibility (New Model and Edit Existing only) */}
        {(mode === 'new_model' || mode === 'edit_existing') && (
          <div className="flex items-center gap-1.5">
            <span className="text-zinc-400">Visibility:</span>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onPatch({ availability: 'Public' })}
              className={pillClass(state.availability === 'Public')}
            >
              Public
            </button>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onPatch({ availability: 'Private', sfwOnly: true, nsfw: false })}
              className={pillClass(state.availability === 'Private')}
              title="Private models are visible only to you and require SFW Only on Civitai"
            >
              Private (SFW Only)
            </button>
          </div>
        )}

        {/* Require login to download */}
        {state.usageControl === 'Download' && (
          <label className="inline-flex items-center gap-1.5 text-zinc-300 cursor-pointer">
            <input
              type="checkbox"
              disabled={disabled}
              checked={state.requireAuth}
              onChange={(e) => onPatch({ requireAuth: e.target.checked })}
              className="accent-indigo-500"
            />
            <span>Require sign-in to download</span>
          </label>
        )}
      </div>

      {/* Optional Early Access configuration */}
      {state.earlyAccessEnabled && (
        <div className="p-3 rounded-lg bg-amber-500/5 border border-amber-500/25 space-y-2.5">
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-4 gap-3">
            <div>
              <label className="block text-[11px] text-zinc-300 mb-1">
                Timeframe (days, 1–30) <span className="text-rose-400">*</span>
              </label>
              <input
                type="text"
                inputMode="numeric"
                disabled={disabled}
                value={state.earlyAccessDaysText}
                onChange={(e) =>
                  onPatch({ earlyAccessDaysText: e.target.value.replace(/[^\d]/g, '') })
                }
                placeholder="e.g. 7"
                className={inputClass}
              />
            </div>

            {state.usageControl === 'Download' && (
              <div>
                <label className="block text-[11px] text-zinc-300 mb-1">
                  Download Price (Buzz, min 100) <span className="text-rose-400">*</span>
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  disabled={disabled}
                  value={state.earlyAccessDownloadPriceText}
                  onChange={(e) =>
                    onPatch({ earlyAccessDownloadPriceText: e.target.value.replace(/[^\d]/g, '') })
                  }
                  placeholder="e.g. 500"
                  className={inputClass}
                />
              </div>
            )}

            <div>
              <label className="block text-[11px] text-zinc-300 mb-1">On-site Generation</label>
              <select
                disabled={disabled}
                value={state.earlyAccessGenMode}
                onChange={(e) =>
                  onPatch({ earlyAccessGenMode: e.target.value === 'free' ? 'free' : 'paid' })
                }
                className={`${inputClass} font-sans`}
              >
                <option value="free">Free during Early Access</option>
                <option value="paid">Paid Buzz Unlock</option>
              </select>
            </div>

            {state.earlyAccessGenMode === 'paid' && (
              <div>
                <label className="block text-[11px] text-zinc-300 mb-1">
                  Gen Price (Buzz, min 50)
                  {state.usageControl === 'Generation' && <span className="text-rose-400"> *</span>}
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  disabled={disabled}
                  value={state.earlyAccessGenPriceText}
                  onChange={(e) =>
                    onPatch({ earlyAccessGenPriceText: e.target.value.replace(/[^\d]/g, '') })
                  }
                  placeholder={state.usageControl === 'Download' ? 'Same as download' : 'e.g. 100'}
                  className={inputClass}
                />
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[11px] text-zinc-300">
            {state.earlyAccessGenMode === 'paid' && (
              <div className="flex items-center gap-2">
                <label className="text-zinc-400 whitespace-nowrap">Free Trial Gens (opt):</label>
                <input
                  type="text"
                  inputMode="numeric"
                  disabled={disabled}
                  value={state.earlyAccessTrialLimitText}
                  onChange={(e) =>
                    onPatch({ earlyAccessTrialLimitText: e.target.value.replace(/[^\d]/g, '') })
                  }
                  placeholder="0"
                  className="w-20 px-2 py-1 rounded-md bg-zinc-950 border border-zinc-800 focus:border-indigo-500 focus:outline-none text-xs font-mono text-zinc-100"
                />
              </div>
            )}

            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                disabled={disabled}
                checked={state.earlyAccessAcceptsBlueBuzz}
                onChange={(e) => onPatch({ earlyAccessAcceptsBlueBuzz: e.target.checked })}
                className="accent-indigo-500"
              />
              <span>Accept Blue Buzz</span>
            </label>

            <label className="inline-flex items-center gap-1.5 cursor-pointer text-amber-200">
              <input
                type="checkbox"
                disabled={disabled}
                checked={state.earlyAccessRightsAffirmed}
                onChange={(e) => onPatch({ earlyAccessRightsAffirmed: e.target.checked })}
                className="accent-amber-500"
              />
              <span>I affirm I hold the rights to monetize this version on Civitai</span>
            </label>
          </div>
        </div>
      )}
    </div>
  );
};
