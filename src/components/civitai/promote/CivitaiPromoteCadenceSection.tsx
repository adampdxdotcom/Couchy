import React from 'react';
import { Sparkles } from 'lucide-react';
import type { CivitaiDomain } from '../../../shared/apiCivitaiShareTypes.ts';
import type { CivitaiPromoteCadenceMode } from '../../../shared/civitaiPromoteTypes.ts';

const WEEKDAY_OPTIONS = [
  { idx: 0, label: 'Sun' },
  { idx: 1, label: 'Mon' },
  { idx: 2, label: 'Tue' },
  { idx: 3, label: 'Wed' },
  { idx: 4, label: 'Thu' },
  { idx: 5, label: 'Fri' },
  { idx: 6, label: 'Sat' },
];

interface CivitaiPromoteCadenceSectionProps {
  imagesPerPost: number;
  onChangeImagesPerPost: (count: number) => void;
  targetDomain: CivitaiDomain;
  onChangeTargetDomain: (domain: CivitaiDomain) => void;
  titleTemplate: string;
  onChangeTitleTemplate: (val: string) => void;
  detail: string;
  onChangeDetail: (val: string) => void;
  tagsInput: string;
  onChangeTagsInput: (val: string) => void;
  startDate: string;
  onChangeStartDate: (val: string) => void;
  timeOfDay: string;
  onChangeTimeOfDay: (val: string) => void;
  cadenceMode: CivitaiPromoteCadenceMode;
  onChangeCadenceMode: (mode: CivitaiPromoteCadenceMode) => void;
  intervalDays: number;
  onChangeIntervalDays: (days: number) => void;
  weekdays: number[];
  onToggleWeekday: (dayIdx: number) => void;
  maxPostsPerDay: number;
  onChangeMaxPostsPerDay: (max: number) => void;
  skipOccupiedDays: boolean;
  onChangeSkipOccupiedDays: (skip: boolean) => void;
  peakWeekdays: number[];
  peakWeekdayLabels: string[];
  isLocked: boolean;
}

/**
 * Steps 2 & 3 of the Promote Model modal: post grouping/defaults (4 images per post default)
 * and drip schedule cadence with Insights peak-weekday hints and collision skipping.
 */
export const CivitaiPromoteCadenceSection: React.FC<CivitaiPromoteCadenceSectionProps> = ({
  imagesPerPost,
  onChangeImagesPerPost,
  targetDomain,
  onChangeTargetDomain,
  titleTemplate,
  onChangeTitleTemplate,
  detail,
  onChangeDetail,
  tagsInput,
  onChangeTagsInput,
  startDate,
  onChangeStartDate,
  timeOfDay,
  onChangeTimeOfDay,
  cadenceMode,
  onChangeCadenceMode,
  intervalDays,
  onChangeIntervalDays,
  weekdays,
  onToggleWeekday,
  maxPostsPerDay,
  onChangeMaxPostsPerDay,
  skipOccupiedDays,
  onChangeSkipOccupiedDays,
  peakWeekdays,
  peakWeekdayLabels,
  isLocked,
}) => {
  const peakSet = new Set(peakWeekdays);

  return (
    <div className="space-y-4">
      {/* Step 2: Grouping & Post Defaults */}
      <section className="space-y-2.5 pt-1 border-t border-zinc-800/80">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-300">
            2. Grouping &amp; Post Defaults
          </h3>
          <div className="inline-flex rounded-lg bg-zinc-950 border border-zinc-800 p-0.5 text-[11px]">
            {(['civitai.com', 'civitai.red'] as const).map((dom) => (
              <button
                key={dom}
                type="button"
                disabled={isLocked}
                onClick={() => onChangeTargetDomain(dom)}
                className={`px-2 py-0.5 rounded-md cursor-pointer transition-colors disabled:opacity-50 ${
                  targetDomain === dom
                    ? 'bg-zinc-800 text-zinc-100 font-medium'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                {dom}
              </button>
            ))}
          </div>
        </div>

        {/* Images per post selector (defaults to 4 per post) */}
        <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-300">
          <span className="text-[11px] text-zinc-400">Posts:</span>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="radio"
              name="promote-grouping"
              checked={imagesPerPost === 1}
              disabled={isLocked}
              onChange={() => onChangeImagesPerPost(1)}
              className="text-indigo-500 focus:ring-indigo-500/40"
            />
            <span>1 image each</span>
          </label>
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input
              type="radio"
              name="promote-grouping"
              checked={imagesPerPost > 1}
              disabled={isLocked}
              onChange={() => onChangeImagesPerPost(imagesPerPost > 1 ? imagesPerPost : 4)}
              className="text-indigo-500 focus:ring-indigo-500/40"
            />
            <input
              type="number"
              min={2}
              max={20}
              disabled={isLocked}
              value={imagesPerPost > 1 ? imagesPerPost : 4}
              onChange={(e) => {
                const v = Math.max(2, Math.min(20, Number(e.target.value) || 4));
                onChangeImagesPerPost(v);
              }}
              className="w-14 px-2 py-1 rounded-md bg-zinc-950 border border-zinc-800 text-zinc-100 font-mono tabular-nums text-xs focus:outline-none focus:border-indigo-500"
            />
            <span>per post</span>
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <label className="space-y-1">
            <span className="text-[11px] text-zinc-400">
              Title template <span className="text-zinc-500">({'{model}'}, {'{n}'})</span>
            </span>
            <input
              type="text"
              disabled={isLocked}
              value={titleTemplate}
              maxLength={120}
              onChange={(e) => onChangeTitleTemplate(e.target.value)}
              placeholder="{model} — Set {n}"
              className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500 disabled:opacity-50"
            />
          </label>

          <label className="space-y-1">
            <span className="text-[11px] text-zinc-400">Shared tags (comma separated)</span>
            <input
              type="text"
              disabled={isLocked}
              value={tagsInput}
              onChange={(e) => onChangeTagsInput(e.target.value)}
              placeholder="portrait, lora, showcase"
              className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500 disabled:opacity-50"
            />
          </label>
        </div>

        <label className="block space-y-1">
          <span className="text-[11px] text-zinc-400">Shared description (optional)</span>
          <textarea
            rows={2}
            disabled={isLocked}
            value={detail}
            maxLength={2000}
            onChange={(e) => onChangeDetail(e.target.value)}
            placeholder="Optional notes, trigger word reminder, or recommended weight…"
            className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 focus:outline-none focus:border-indigo-500 resize-none disabled:opacity-50"
          />
        </label>
      </section>

      {/* Step 3: Drip Cadence */}
      <section className="space-y-2.5 pt-1 border-t border-zinc-800/80">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[11px] font-semibold uppercase tracking-wider text-zinc-300">
            3. Drip Cadence
          </h3>
          {peakWeekdayLabels.length > 0 && (
            <span className="inline-flex items-center gap-1 text-[11px] text-indigo-300">
              <Sparkles className="w-3 h-3" />
              <span>Insights peak: {peakWeekdayLabels.join(' & ')}</span>
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          <label className="space-y-1">
            <span className="text-[11px] text-zinc-400">Start date</span>
            <input
              type="date"
              disabled={isLocked}
              value={startDate}
              onChange={(e) => onChangeStartDate(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs font-mono tabular-nums text-zinc-100 focus:outline-none focus:border-indigo-500 disabled:opacity-50"
            />
          </label>

          <label className="space-y-1">
            <span className="text-[11px] text-zinc-400">Post time (local)</span>
            <input
              type="time"
              disabled={isLocked}
              value={timeOfDay}
              onChange={(e) => onChangeTimeOfDay(e.target.value)}
              className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs font-mono tabular-nums text-zinc-100 focus:outline-none focus:border-indigo-500 disabled:opacity-50"
            />
          </label>

          <label className="space-y-1">
            <span className="text-[11px] text-zinc-400">Max posts / day</span>
            <input
              type="number"
              min={1}
              max={5}
              disabled={isLocked}
              value={maxPostsPerDay}
              onChange={(e) =>
                onChangeMaxPostsPerDay(Math.max(1, Math.min(5, Number(e.target.value) || 1)))
              }
              className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs font-mono tabular-nums text-zinc-100 focus:outline-none focus:border-indigo-500 disabled:opacity-50"
            />
          </label>
        </div>

        {/* Cadence mode selector */}
        <div className="flex flex-wrap items-center gap-3 pt-0.5">
          <div className="inline-flex rounded-lg bg-zinc-950 border border-zinc-800 p-0.5 text-[11px]">
            <button
              type="button"
              disabled={isLocked}
              onClick={() => onChangeCadenceMode('interval')}
              className={`px-2.5 py-1 rounded-md cursor-pointer transition-colors disabled:opacity-50 ${
                cadenceMode === 'interval'
                  ? 'bg-zinc-800 text-zinc-100 font-medium'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Every N days
            </button>
            <button
              type="button"
              disabled={isLocked}
              onClick={() => onChangeCadenceMode('weekdays')}
              className={`px-2.5 py-1 rounded-md cursor-pointer transition-colors disabled:opacity-50 ${
                cadenceMode === 'weekdays'
                  ? 'bg-zinc-800 text-zinc-100 font-medium'
                  : 'text-zinc-400 hover:text-zinc-200'
              }`}
            >
              Pick weekdays
            </button>
          </div>

          {cadenceMode === 'interval' ? (
            <label className="inline-flex items-center gap-1.5 text-xs text-zinc-300">
              <span>Every</span>
              <input
                type="number"
                min={1}
                max={30}
                disabled={isLocked}
                value={intervalDays}
                onChange={(e) =>
                  onChangeIntervalDays(Math.max(1, Math.min(30, Number(e.target.value) || 1)))
                }
                className="w-14 px-2 py-1 rounded-md bg-zinc-950 border border-zinc-800 text-zinc-100 font-mono tabular-nums text-xs focus:outline-none focus:border-indigo-500"
              />
              <span>{intervalDays === 1 ? 'day' : 'days'}</span>
            </label>
          ) : (
            <div className="flex flex-wrap items-center gap-1">
              {WEEKDAY_OPTIONS.map((day) => {
                const active = weekdays.includes(day.idx);
                const isPeak = peakSet.has(day.idx);
                return (
                  <button
                    key={day.idx}
                    type="button"
                    disabled={isLocked}
                    onClick={() => onToggleWeekday(day.idx)}
                    title={isPeak ? `${day.label} (Insights peak engagement day)` : day.label}
                    className={`px-2 py-1 rounded-md border text-[11px] font-medium cursor-pointer transition-colors disabled:opacity-50 ${
                      active
                        ? 'bg-indigo-600/25 border-indigo-500/70 text-indigo-100'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {day.label}
                    {isPeak && <span className="ml-0.5 text-amber-400">★</span>}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <label className="inline-flex items-center gap-1.5 text-[11px] text-zinc-300 cursor-pointer select-none">
          <input
            type="checkbox"
            checked={skipOccupiedDays}
            disabled={isLocked}
            onChange={(e) => onChangeSkipOccupiedDays(e.target.checked)}
            className="rounded border-zinc-700 bg-zinc-950 text-indigo-500 focus:ring-indigo-500/40"
          />
          <span>Skip dates that already have a scheduled Civitai post</span>
        </label>
      </section>
    </div>
  );
};
