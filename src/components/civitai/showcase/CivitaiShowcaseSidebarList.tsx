import React from 'react';
import {
  ArrowDown,
  ArrowUp,
  Box,
  Clock,
  EyeOff,
  FileText,
  Image as ImageIcon,
  Plus,
  Sparkles,
} from 'lucide-react';
import type {
  CivitaiProfileSectionSetting,
  CivitaiShowcaseScheduleRecord,
  CivitaiShowcaseSection,
  CivitaiShowcaseSectionType,
} from '../../../shared/civitaiShowcaseTypes.ts';
import { formatShortScheduleBadge } from './civitaiShowcaseReleaseUtils.ts';

export interface ScheduledOnlySectionEntry {
  job: CivitaiShowcaseScheduleRecord;
  section: CivitaiShowcaseSection;
  setting: CivitaiProfileSectionSetting;
  isDirty: boolean;
}

interface CivitaiShowcaseSidebarListProps {
  draftSections: CivitaiShowcaseSection[];
  scheduledOnlyEntries: ScheduledOnlySectionEntry[];
  selectedId: string | null;
  maxSections: number;
  classicPinnedCount: number | null;
  pendingScheduleCountBySectionId: Map<string, number>;
  getSettingForSection: (sectionId: string) => CivitaiProfileSectionSetting;
  onSelectSection: (sectionId: string) => void;
  onAddSection: (type: CivitaiShowcaseSectionType) => void;
  onMoveSection: (index: number, delta: -1 | 1) => void;
}

function getSectionIcon(type: CivitaiShowcaseSectionType) {
  if (type === 'Model') return Box;
  if (type === 'Article') return FileText;
  return ImageIcon;
}

/**
 * Left sidebar list of live/draft Civitai Showcase Sections plus italicized
 * scheduled-only sections queued in Couchy that are not live on Civitai yet.
 */
export const CivitaiShowcaseSidebarList: React.FC<CivitaiShowcaseSidebarListProps> = ({
  draftSections,
  scheduledOnlyEntries,
  selectedId,
  maxSections,
  classicPinnedCount,
  pendingScheduleCountBySectionId,
  getSettingForSection,
  onSelectSection,
  onAddSection,
  onMoveSection,
}) => {
  const totalSectionCount = draftSections.length + scheduledOnlyEntries.length;

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3 space-y-3">
      <div className="space-y-1.5">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-zinc-400 px-1">
          Create New Section
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {(['Model', 'Article', 'Image'] as const).map((type) => {
            const Icon = getSectionIcon(type);
            return (
              <button
                key={type}
                type="button"
                disabled={draftSections.length >= maxSections}
                onClick={() => onAddSection(type)}
                className="inline-flex items-center justify-center gap-1 py-1.5 px-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 hover:border-indigo-500/50 text-[11px] font-medium text-zinc-200 disabled:opacity-40 transition-colors cursor-pointer"
              >
                <Plus className="w-3 h-3 text-indigo-400" />
                <Icon className="w-3 h-3 text-zinc-400" />
                <span>{type}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="border-t border-zinc-800/80 pt-2.5 space-y-1.5">
        {totalSectionCount === 0 ? (
          <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/50 p-4 text-center text-[11px] text-zinc-500">
            No custom showcase sections yet. Create one above to feature your work.
          </div>
        ) : (
          <>
            {draftSections.map((section, idx) => {
              const Icon = getSectionIcon(section.type);
              const setting = getSettingForSection(section.id);
              const isSelected = section.id === selectedId;
              const pendingCount = pendingScheduleCountBySectionId.get(section.id) ?? 0;

              return (
                <div
                  key={section.id}
                  onClick={() => onSelectSection(section.id)}
                  className={`flex items-center gap-2 px-2.5 py-2 rounded-lg border transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-indigo-600/15 border-indigo-500/60 text-zinc-100'
                      : 'bg-zinc-950/60 border-zinc-800/80 hover:border-zinc-700 text-zinc-300'
                  }`}
                >
                  <Icon
                    className={`w-3.5 h-3.5 shrink-0 ${
                      isSelected ? 'text-indigo-400' : 'text-zinc-500'
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-medium truncate">
                      {section.title.trim() || 'Untitled Section'}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-zinc-500">
                      <span>{section.type}</span>
                      <span>·</span>
                      <span>{section.items.length} items</span>
                      {!setting.enabled && (
                        <>
                          <span>·</span>
                          <span className="inline-flex items-center gap-0.5 text-amber-400/90">
                            <EyeOff className="w-2.5 h-2.5" />
                            Hidden
                          </span>
                        </>
                      )}
                      {pendingCount > 0 && (
                        <>
                          <span>·</span>
                          <span
                            title={`${pendingCount} scheduled showcase action(s)`}
                            className="inline-flex items-center gap-0.5 text-violet-300"
                          >
                            <Clock className="w-2.5 h-2.5" />
                            {pendingCount}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                  <div
                    className="flex flex-col gap-0.5 shrink-0"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => onMoveSection(idx, -1)}
                      title="Move section up"
                      className="p-0.5 rounded text-zinc-500 hover:text-zinc-200 disabled:opacity-25 cursor-pointer"
                    >
                      <ArrowUp className="w-3 h-3" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === draftSections.length - 1}
                      onClick={() => onMoveSection(idx, 1)}
                      title="Move section down"
                      className="p-0.5 rounded text-zinc-500 hover:text-zinc-200 disabled:opacity-25 cursor-pointer"
                    >
                      <ArrowDown className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              );
            })}

            {/* Italicized scheduled-only sections queued in Couchy (not yet live on Civitai) */}
            {scheduledOnlyEntries.map(({ job, section, isDirty }) => {
              const Icon = getSectionIcon(section.type);
              const isSelected = section.id === selectedId;
              const shortWhen = formatShortScheduleBadge(job.scheduledAt);

              return (
                <div
                  key={`scheduled-${job.id}`}
                  onClick={() => onSelectSection(section.id)}
                  title={`Scheduled to publish ${shortWhen ?? job.scheduledAt} (not yet live on Civitai)`}
                  className={`flex items-center gap-2 px-2.5 py-2 rounded-lg border border-dashed transition-colors cursor-pointer ${
                    isSelected
                      ? 'bg-violet-600/20 border-violet-400/80 text-violet-100'
                      : 'bg-violet-950/15 border-violet-500/40 hover:border-violet-400/70 text-zinc-300'
                  }`}
                >
                  <Icon
                    className={`w-3.5 h-3.5 shrink-0 ${
                      isSelected ? 'text-violet-300' : 'text-violet-400/80'
                    }`}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-xs font-medium italic truncate">
                        {section.title.trim() || 'Untitled Section'}
                      </span>
                      {isDirty && (
                        <span
                          title="Unsaved changes to scheduled section"
                          className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"
                        />
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1 text-[10px] text-zinc-400">
                      <span>{section.type}</span>
                      <span>·</span>
                      <span>{section.items.length} items</span>
                      <span>·</span>
                      <span className="inline-flex items-center gap-0.5 text-violet-300">
                        <Clock className="w-2.5 h-2.5" />
                        <span>{shortWhen ?? 'Scheduled'}</span>
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </>
        )}
      </div>

      {/* Classic Profile Showcase reference footer */}
      {classicPinnedCount !== null && (
        <div className="border-t border-zinc-800/80 pt-2.5 px-1 flex items-center justify-between text-[11px] text-zinc-400">
          <span className="inline-flex items-center gap-1.5">
            <Sparkles className="w-3.5 h-3.5 text-amber-400" />
            Classic Profile Showcase
          </span>
          <span className="font-mono text-zinc-300">{classicPinnedCount} pinned</span>
        </div>
      )}
    </div>
  );
};
