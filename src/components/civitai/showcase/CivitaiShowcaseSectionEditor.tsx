import React, { useMemo } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Box,
  CalendarClock,
  Clock,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Image as ImageIcon,
  Link2,
  Trash2,
} from 'lucide-react';
import {
  CIVITAI_SHOWCASE_HIDDEN_ON,
  type CivitaiProfileSectionSetting,
  type CivitaiShowcaseCatalogItem,
  type CivitaiShowcaseSection,
  type CivitaiShowcaseSectionType,
} from '../../../shared/civitaiShowcaseTypes.ts';
import { CivitaiShowcaseItemPicker } from './CivitaiShowcaseItemPicker.tsx';
import {
  formatShortScheduleBadge,
  getShowcaseReleaseLock,
  isCatalogItemUnreleased,
} from './civitaiShowcaseReleaseUtils.ts';

interface CivitaiShowcaseSectionEditorProps {
  section: CivitaiShowcaseSection;
  setting: CivitaiProfileSectionSetting;
  catalogItems: CivitaiShowcaseCatalogItem[];
  limits: {
    maxItemsPerSection: number;
    maxTitleLength: number;
    maxButtonLabelLength: number;
  };
  onChangeSection: (updated: CivitaiShowcaseSection) => void;
  onChangeSetting: (updated: CivitaiProfileSectionSetting) => void;
  onDeleteSection: () => void;
  onOpenScheduler?: () => void;
}

const SECTION_TYPE_META: Record<
  CivitaiShowcaseSectionType,
  { label: string; Icon: React.FC<{ className?: string }>; baseUrl: string }
> = {
  Model: { label: 'Models', Icon: Box, baseUrl: 'https://civitai.com/models/' },
  Article: { label: 'Articles', Icon: FileText, baseUrl: 'https://civitai.com/articles/' },
  Image: { label: 'Images', Icon: ImageIcon, baseUrl: 'https://civitai.com/images/' },
};

/**
 * Right-hand configuration & item-ordering panel for a single custom Civitai Showcase Section.
 */
export const CivitaiShowcaseSectionEditor: React.FC<CivitaiShowcaseSectionEditorProps> = ({
  section,
  setting,
  catalogItems,
  limits,
  onChangeSection,
  onChangeSetting,
  onDeleteSection,
  onOpenScheduler,
}) => {
  const catalogById = useMemo(() => {
    const map = new Map<number, CivitaiShowcaseCatalogItem>();
    for (const item of catalogItems) {
      map.set(item.entityId, item);
    }
    return map;
  }, [catalogItems]);

  const releaseLock = useMemo(
    () => getShowcaseReleaseLock(section.items, catalogItems),
    [section.items, catalogItems]
  );

  const typeMeta = SECTION_TYPE_META[section.type];
  const TypeIcon = typeMeta.Icon;
  const hiddenOn = section.hiddenOn ?? CIVITAI_SHOWCASE_HIDDEN_ON.BOTH;

  const updateButtonField = (field: 'label' | 'url', value: string) => {
    const nextLabel = field === 'label' ? value : section.button?.label ?? '';
    const nextUrl = field === 'url' ? value : section.button?.url ?? '';
    if (!nextLabel.trim() && !nextUrl.trim()) {
      const { button: _removed, ...rest } = section;
      onChangeSection(rest);
      return;
    }
    onChangeSection({
      ...section,
      button: { label: nextLabel, url: nextUrl },
    });
  };

  const moveItem = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= section.items.length) return;
    const next = [...section.items];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    onChangeSection({ ...section, items: next });
  };

  const removeItem = (entityId: number) => {
    onChangeSection({
      ...section,
      items: section.items.filter((id) => id !== entityId),
    });
  };

  const addItem = (entityId: number) => {
    if (section.items.includes(entityId) || section.items.length >= limits.maxItemsPerSection) {
      return;
    }
    onChangeSection({
      ...section,
      items: [...section.items, entityId],
    });
  };

  return (
    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-4">
      {/* Header row */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-zinc-800">
        <div className="flex items-center gap-2 min-w-0">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-indigo-500/15 border border-indigo-500/30 text-indigo-300 text-[11px] font-medium">
            <TypeIcon className="w-3.5 h-3.5" />
            {typeMeta.label} Section
          </span>
          <span className="text-[11px] text-zinc-500 font-mono truncate">id: {section.id}</span>
        </div>

        <button
          type="button"
          onClick={onDeleteSection}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-red-900/60 bg-red-950/30 hover:bg-red-950/60 text-red-300 text-[11px] font-medium transition-colors cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
          Delete Section
        </button>
      </div>

      {/* Section Title + Placement Controls */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="text-[11px] font-medium text-zinc-300">Section Title</label>
            <span className="text-[10px] text-zinc-500">
              {section.title.length}/{limits.maxTitleLength}
            </span>
          </div>
          <input
            type="text"
            maxLength={limits.maxTitleLength}
            value={section.title}
            onChange={(e) => onChangeSection({ ...section, title: e.target.value })}
            placeholder="e.g. Featured Character LoRAs"
            className="w-full px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-indigo-500"
          />
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[11px] font-medium text-zinc-300 mb-1">
              Profile Display
            </label>
            <button
              type="button"
              onClick={() => onChangeSetting({ ...setting, enabled: !setting.enabled })}
              className={`w-full inline-flex items-center justify-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                setting.enabled
                  ? 'bg-emerald-950/35 border-emerald-700/60 text-emerald-300'
                  : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
              }`}
            >
              {setting.enabled ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
              {setting.enabled ? 'Visible' : 'Hidden'}
            </button>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-zinc-300 mb-1">
              Layout Width
            </label>
            <div className="grid grid-cols-2 rounded-lg border border-zinc-800 bg-zinc-950 p-0.5">
              {(['full', 'half'] as const).map((w) => {
                const active = (setting.width ?? 'full') === w;
                return (
                  <button
                    key={w}
                    type="button"
                    onClick={() => onChangeSetting({ ...setting, width: w })}
                    className={`py-1 rounded-md text-[11px] font-medium capitalize transition-colors cursor-pointer ${
                      active ? 'bg-indigo-600 text-white' : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {w}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Site Visibility + Optional CTA Button */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div>
          <label className="block text-[11px] font-medium text-zinc-300 mb-1">
            Site Visibility
          </label>
          <select
            value={hiddenOn}
            onChange={(e) =>
              onChangeSection({ ...section, hiddenOn: Number(e.target.value) })
            }
            className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-200 focus:outline-none focus:border-indigo-500"
          >
            <option value={CIVITAI_SHOWCASE_HIDDEN_ON.BOTH}>Show on .com &amp; .red</option>
            <option value={CIVITAI_SHOWCASE_HIDDEN_ON.HIDE_RED}>civitai.com only</option>
            <option value={CIVITAI_SHOWCASE_HIDDEN_ON.HIDE_COM}>civitai.red only</option>
          </select>
        </div>

        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="text-[11px] font-medium text-zinc-300 flex items-center gap-1">
              <Link2 className="w-3 h-3 text-zinc-500" />
              Button Label (optional)
            </label>
            <span className="text-[10px] text-zinc-500">
              {(section.button?.label ?? '').length}/{limits.maxButtonLabelLength}
            </span>
          </div>
          <input
            type="text"
            maxLength={limits.maxButtonLabelLength}
            value={section.button?.label ?? ''}
            onChange={(e) => updateButtonField('label', e.target.value)}
            placeholder="e.g. View All Models"
            className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-indigo-500"
          />
        </div>

        <div>
          <label className="block text-[11px] font-medium text-zinc-300 mb-1">
            Button URL (optional)
          </label>
          <input
            type="text"
            value={section.button?.url ?? ''}
            onChange={(e) => updateButtonField('url', e.target.value)}
            placeholder="/user/... or https://..."
            className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-200 placeholder-zinc-500 focus:outline-none focus:border-indigo-500"
          />
        </div>
      </div>

      {/* Selected Items List */}
      <div className="space-y-2 pt-2 border-t border-zinc-800/80">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
            Items in Section ({section.items.length} / {limits.maxItemsPerSection})
          </span>
          {section.items.length > 0 && (
            <span className="text-[10px] text-zinc-500">
              Top items appear first on your Civitai profile
            </span>
          )}
        </div>

        {releaseLock && (
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-lg bg-violet-950/30 border border-violet-500/40 text-[11px] text-violet-200">
            <div className="flex items-center gap-2 min-w-0">
              <Clock className="w-3.5 h-3.5 text-violet-300 shrink-0" />
              <span>
                Includes{' '}
                <span className="font-semibold text-white">
                  {releaseLock.unreleasedItems.length}
                </span>{' '}
                scheduled {section.type === 'Image' ? 'photo' : section.type.toLowerCase()}
                {releaseLock.unreleasedItems.length === 1 ? '' : 's'} — last goes live{' '}
                <span className="font-mono text-violet-100">
                  {formatShortScheduleBadge(releaseLock.latestReleaseIso)}
                </span>
                . Earliest safe showcase release is{' '}
                <span className="font-mono text-violet-100">
                  {formatShortScheduleBadge(releaseLock.earliestAllowedIso)}
                </span>{' '}
                (+2m).
              </span>
            </div>
            {onOpenScheduler && (
              <button
                type="button"
                onClick={onOpenScheduler}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-violet-600 hover:bg-violet-500 text-white text-[11px] font-medium shrink-0 transition-colors cursor-pointer"
              >
                <CalendarClock className="w-3 h-3" />
                <span>
                  Schedule with {section.type === 'Image' ? 'Photos' : `${section.type}s`} (+2m)
                </span>
              </button>
            )}
          </div>
        )}

        {section.items.length === 0 ? (
          <div className="rounded-lg border border-dashed border-zinc-800 bg-zinc-950/50 p-5 text-center text-xs text-zinc-500">
            No items in this section yet. Pick from your {typeMeta.label.toLowerCase()} below to add
            them.
          </div>
        ) : (
          <div className="space-y-1.5 max-h-72 overflow-y-auto pr-1">
            {section.items.map((entityId, index) => {
              const info = catalogById.get(entityId);
              const itemUrl = info?.url ?? `${typeMeta.baseUrl}${entityId}`;
              const unreleased = isCatalogItemUnreleased(info);
              const scheduleLabel = unreleased ? formatShortScheduleBadge(info?.scheduledAt) : null;
              return (
                <div
                  key={entityId}
                  className={`flex items-center gap-2.5 px-2.5 py-2 rounded-lg bg-zinc-950/80 border ${
                    unreleased ? 'border-violet-500/40' : 'border-zinc-800/90'
                  }`}
                >
                  <span className="w-5 text-center text-[10px] font-mono text-zinc-500 shrink-0">
                    {index + 1}
                  </span>
                  <div className="w-9 h-9 rounded-md overflow-hidden bg-zinc-900 border border-zinc-800 shrink-0 flex items-center justify-center text-[10px] text-zinc-500">
                    {info?.thumbnailUrl ? (
                      <img
                        src={info.thumbnailUrl}
                        alt=""
                        className="w-full h-full object-cover"
                        loading="lazy"
                      />
                    ) : (
                      <TypeIcon className="w-4 h-4 text-zinc-600" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="text-xs font-medium text-zinc-100 truncate">
                        {info?.title ?? `${section.type} #${entityId}`}
                      </span>
                      {unreleased && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-violet-950/80 border border-violet-500/45 text-[9px] font-medium text-violet-200 shrink-0">
                          <Clock className="w-2.5 h-2.5" />
                          <span>Scheduled · {scheduleLabel ?? 'Pending'}</span>
                        </span>
                      )}
                    </div>
                    <div className="text-[10px] text-zinc-500 truncate">
                      #{entityId}
                      {info?.characterName ? ` · ${info.characterName}` : ''}
                      {info?.subtitle ? ` · ${info.subtitle}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <a
                      href={itemUrl}
                      target="_blank"
                      rel="noreferrer"
                      title="Open on Civitai"
                      className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 transition-colors"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                    <button
                      type="button"
                      disabled={index === 0}
                      onClick={() => moveItem(index, -1)}
                      title="Move up"
                      className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 disabled:opacity-30 transition-colors cursor-pointer"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={index === section.items.length - 1}
                      onClick={() => moveItem(index, 1)}
                      title="Move down"
                      className="p-1.5 rounded-md text-zinc-400 hover:text-zinc-100 hover:bg-zinc-800 disabled:opacity-30 transition-colors cursor-pointer"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => removeItem(entityId)}
                      title="Remove from section"
                      className="p-1.5 rounded-md text-zinc-400 hover:text-red-300 hover:bg-red-950/50 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Picker to add more items */}
      <CivitaiShowcaseItemPicker
        sectionType={section.type}
        catalogItems={catalogItems}
        selectedItemIds={section.items}
        maxItems={limits.maxItemsPerSection}
        onAddItemId={addItem}
        onRemoveItemId={removeItem}
      />
    </div>
  );
};
