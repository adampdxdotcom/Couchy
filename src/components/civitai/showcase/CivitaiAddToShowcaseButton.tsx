import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CalendarClock, Check, LayoutGrid, Loader2, Plus, Sparkles } from 'lucide-react';
import { api } from '../../../api/client.ts';
import type {
  CivitaiShowcaseSectionType,
  CivitaiShowcaseStateResponse,
} from '../../../shared/civitaiShowcaseTypes.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';
import {
  formatDateTimeLabel,
  getDefaultScheduleLocalValue,
  localDateTimeToIso,
} from '../upload/civitaiUploadHelpers.ts';
import {
  getCachedCivitaiShowcase,
  loadCivitaiShowcaseState,
  notifyCivitaiShowcaseSchedulesChanged,
  setCachedCivitaiShowcase,
  subscribeCivitaiShowcase,
} from './civitaiShowcaseCache.ts';

interface CivitaiAddToShowcaseButtonProps {
  entityType: CivitaiShowcaseSectionType;
  entityId: number;
  /** Visual density: `'default'` for toolbars, `'compact'` for dense cards & inspector headers. */
  size?: 'default' | 'compact';
  onPushToast?: (text: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
}

/**
 * Reusable quick-add button + portal-anchored popover that lets the user pin an owned
 * Model, Published Article, or Published Image into any matching Civitai Showcase Section,
 * the Classic Profile Showcase, or a newly created section in one click.
 */
export const CivitaiAddToShowcaseButton: React.FC<CivitaiAddToShowcaseButtonProps> = ({
  entityType,
  entityId,
  size = 'default',
  onPushToast,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [state, setState] = useState<CivitaiShowcaseStateResponse | null>(() =>
    getCachedCivitaiShowcase()
  );
  const [isLoading, setIsLoading] = useState(false);
  const [busyTarget, setBusyTarget] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newTitle, setNewTitle] = useState('');
  const [showNewForm, setShowNewForm] = useState(false);
  const [scheduleLater, setScheduleLater] = useState(false);
  const [scheduleLocal, setScheduleLocal] = useState<string>(getDefaultScheduleLocalValue);
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number } | null>(null);

  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  // Stay synced with global showcase cache updates
  useEffect(() => {
    return subscribeCivitaiShowcase((next) => {
      if (next) setState(next);
    });
  }, []);

  const updatePopoverPosition = useCallback(() => {
    const btn = buttonRef.current;
    if (!btn) return;
    const rect = btn.getBoundingClientRect();
    const popoverWidth = 272;
    const margin = 10;
    const left = Math.max(
      margin,
      Math.min(rect.right - popoverWidth, window.innerWidth - popoverWidth - margin)
    );
    const spaceBelow = window.innerHeight - rect.bottom;
    const top = spaceBelow > 290 ? rect.bottom + 6 : Math.max(margin, rect.top - 290);
    setPopoverPos({ top, left });
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    updatePopoverPosition();

    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        !buttonRef.current?.contains(target) &&
        !popoverRef.current?.contains(target)
      ) {
        setIsOpen(false);
      }
    };
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    window.addEventListener('mousedown', handleOutside);
    window.addEventListener('keydown', handleKey);
    window.addEventListener('resize', updatePopoverPosition);
    window.addEventListener('scroll', updatePopoverPosition, true);
    return () => {
      window.removeEventListener('mousedown', handleOutside);
      window.removeEventListener('keydown', handleKey);
      window.removeEventListener('resize', updatePopoverPosition);
      window.removeEventListener('scroll', updatePopoverPosition, true);
    };
  }, [isOpen, updatePopoverPosition]);

  const handleToggleOpen = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isOpen) {
      setIsOpen(false);
      return;
    }
    setIsOpen(true);
    setError(null);
    setShowNewForm(false);
    if (!state) {
      setIsLoading(true);
    }
    try {
      const loaded = await loadCivitaiShowcaseState();
      setState(loaded);
    } catch (err: unknown) {
      setError(getErrorMessage(err, 'Failed to load showcase sections.'));
    } finally {
      setIsLoading(false);
    }
  };

  const matchingSections = useMemo(
    () => (state?.sections ?? []).filter((s) => s.type === entityType),
    [state, entityType]
  );

  const isInClassic = useMemo(
    () =>
      Boolean(
        state?.classicShowcaseItems.some(
          (item) => item.entityType === entityType && item.entityId === entityId
        )
      ),
    [state, entityType, entityId]
  );

  const isInAnySection = useMemo(
    () => isInClassic || matchingSections.some((s) => s.items.includes(entityId)),
    [isInClassic, matchingSections, entityId]
  );

  const handleAdd = async (sectionId: string, customTitle?: string, sectionLabel?: string) => {
    if (busyTarget) return;
    setError(null);

    if (scheduleLater) {
      const scheduledIso = localDateTimeToIso(scheduleLocal);
      if (!scheduledIso || Date.parse(scheduledIso) <= Date.now()) {
        setError('Choose a future date & time to schedule.');
        return;
      }
      setBusyTarget(sectionId);
      try {
        await api.createCivitaiShowcaseSchedule({
          actionType: 'add_item',
          scheduledAt: scheduledIso,
          payload: {
            sectionId,
            sectionTitle: sectionLabel,
            entityType,
            entityId,
            newSectionTitle: customTitle,
          },
        });
        notifyCivitaiShowcaseSchedulesChanged();
        if (sectionId === '__new__') {
          setNewTitle('');
          setShowNewForm(false);
        }
        const when = formatDateTimeLabel(scheduledIso) ?? scheduledIso;
        onPushToast?.(
          `Scheduled ${entityType} #${entityId} for "${sectionLabel || customTitle || 'Showcase'}" at ${when}.`,
          'success'
        );
        setIsOpen(false);
      } catch (err: unknown) {
        const msg = getErrorMessage(err, 'Failed to schedule showcase add.');
        setError(msg);
        onPushToast?.(msg, 'error');
      } finally {
        setBusyTarget(null);
      }
      return;
    }

    setBusyTarget(sectionId);
    try {
      const res = await api.addItemToCivitaiShowcase({
        sectionId,
        entityType,
        entityId,
        newSectionTitle: customTitle,
      });
      setCachedCivitaiShowcase(res.state);
      setState(res.state);
      if (sectionId === '__new__') {
        setNewTitle('');
        setShowNewForm(false);
      }
      onPushToast?.(
        res.added
          ? `Added to "${res.sectionTitle}" showcase.`
          : `Already in "${res.sectionTitle}".`,
        'success'
      );
    } catch (err: unknown) {
      const msg = getErrorMessage(err, 'Failed to add to showcase.');
      setError(msg);
      onPushToast?.(msg, 'error');
    } finally {
      setBusyTarget(null);
    }
  };

  const maxSections = state?.limits.maxSections ?? 10;
  const maxItems = state?.limits.maxItemsPerSection ?? 32;
  const canCreateNew = (state?.sections.length ?? 0) < maxSections;

  const buttonClasses =
    size === 'compact'
      ? `inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[11px] font-medium whitespace-nowrap cursor-pointer transition-colors ${
          isInAnySection
            ? 'bg-indigo-500/15 border-indigo-500/45 text-indigo-200 hover:bg-indigo-500/25'
            : 'bg-zinc-900 hover:bg-zinc-800 border-zinc-800 hover:border-indigo-500/50 text-zinc-300 hover:text-indigo-200'
        }`
      : `inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[11px] font-medium whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
          isInAnySection
            ? 'bg-indigo-500/15 border-indigo-500/45 text-indigo-200 hover:bg-indigo-500/25'
            : 'bg-zinc-950 border-zinc-800 hover:border-indigo-500/50 text-zinc-200 hover:text-indigo-200'
        }`;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={(e) => void handleToggleOpen(e)}
        className={buttonClasses}
        title="Add to a Civitai Profile Showcase Section"
        aria-expanded={isOpen}
      >
        <LayoutGrid className={size === 'compact' ? 'w-3 h-3 text-indigo-400' : 'w-3.5 h-3.5 text-indigo-400'} />
        <span>Showcase</span>
      </button>

      {isOpen &&
        popoverPos &&
        createPortal(
          <div
            ref={popoverRef}
            style={{ top: popoverPos.top, left: popoverPos.left, width: 272 }}
            onClick={(e) => e.stopPropagation()}
            className="fixed z-50 rounded-xl bg-zinc-900 border border-zinc-700 shadow-2xl p-2.5 text-xs text-zinc-200 space-y-2"
          >
            <div className="flex items-center justify-between px-1 pb-1 border-b border-zinc-800">
              <span className="text-[11px] font-semibold text-zinc-200">
                {scheduleLater ? `Schedule ${entityType} Pin` : `Add ${entityType} to Showcase`}
              </span>
              <button
                type="button"
                onClick={() => {
                  setScheduleLater((prev) => !prev);
                  setError(null);
                }}
                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium cursor-pointer transition-colors ${
                  scheduleLater
                    ? 'bg-violet-600/25 border border-violet-500/50 text-violet-200'
                    : 'bg-zinc-950 border border-zinc-800 text-zinc-400 hover:text-zinc-200'
                }`}
                title="Schedule Couchy to pin this item at a future date & time"
              >
                <CalendarClock className="w-3 h-3" />
                <span>{scheduleLater ? 'Scheduled' : 'Later'}</span>
              </button>
            </div>

            {scheduleLater && (
              <div className="px-1">
                <input
                  type="datetime-local"
                  value={scheduleLocal}
                  onChange={(e) => {
                    setScheduleLocal(e.target.value);
                    setError(null);
                  }}
                  className="w-full px-2 py-1 rounded-md bg-zinc-950 border border-violet-500/40 text-[11px] text-zinc-100 focus:outline-none focus:border-violet-400"
                />
              </div>
            )}

            {isLoading && !state ? (
              <div className="py-5 flex items-center justify-center gap-2 text-[11px] text-zinc-400">
                <Loader2 className="w-3.5 h-3.5 text-indigo-400 animate-spin" />
                <span>Loading sections…</span>
              </div>
            ) : (
              <div className="space-y-1 max-h-56 overflow-y-auto">
                {/* Matching custom sections */}
                {matchingSections.map((sec) => {
                  const alreadyIn = sec.items.includes(entityId);
                  const isFull = !alreadyIn && sec.items.length >= maxItems;
                  const isBusy = busyTarget === sec.id;
                  return (
                    <button
                      key={sec.id}
                      type="button"
                      disabled={alreadyIn || isFull || Boolean(busyTarget)}
                      onClick={() => void handleAdd(sec.id, undefined, sec.title)}
                      className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-left transition-colors ${
                        alreadyIn
                          ? 'bg-emerald-950/30 text-emerald-300 cursor-default'
                          : isFull
                          ? 'text-zinc-500 cursor-not-allowed'
                          : 'hover:bg-zinc-800 text-zinc-200 cursor-pointer'
                      }`}
                    >
                      <span className="truncate font-medium">{sec.title}</span>
                      <span className="shrink-0 flex items-center gap-1 text-[10px] text-zinc-400">
                        {isBusy ? (
                          <Loader2 className="w-3.5 h-3.5 text-indigo-400 animate-spin" />
                        ) : alreadyIn ? (
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <span>
                            {sec.items.length}/{maxItems}
                          </span>
                        )}
                      </span>
                    </button>
                  );
                })}

                {matchingSections.length === 0 && state && (
                  <div className="px-2 py-1.5 text-[11px] text-zinc-500">
                    No {entityType} showcase sections yet.
                  </div>
                )}

                {/* Classic Profile Showcase */}
                {state && (
                  <div className="pt-1 mt-1 border-t border-zinc-800/80">
                    <button
                      type="button"
                      disabled={isInClassic || Boolean(busyTarget)}
                      onClick={() => void handleAdd('__classic__', undefined, 'Profile Showcase')}
                      className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-left transition-colors ${
                        isInClassic
                          ? 'bg-emerald-950/30 text-emerald-300 cursor-default'
                          : 'hover:bg-zinc-800 text-zinc-200 cursor-pointer'
                      }`}
                    >
                      <span className="inline-flex items-center gap-1.5 truncate font-medium">
                        <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                        <span>Profile Showcase (Classic)</span>
                      </span>
                      {busyTarget === '__classic__' ? (
                        <Loader2 className="w-3.5 h-3.5 text-indigo-400 animate-spin shrink-0" />
                      ) : isInClassic ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                      ) : (
                        <Plus className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
                      )}
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Inline Create New Section & Add */}
            {state && canCreateNew && (
              <div className="pt-1.5 border-t border-zinc-800">
                {showNewForm ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!newTitle.trim()) return;
                      void handleAdd('__new__', newTitle.trim());
                    }}
                    className="flex items-center gap-1.5"
                  >
                    <input
                      type="text"
                      autoFocus
                      maxLength={state.limits.maxTitleLength}
                      value={newTitle}
                      onChange={(e) => setNewTitle(e.target.value)}
                      placeholder={`New ${entityType} section title…`}
                      className="flex-1 min-w-0 px-2 py-1 rounded-md bg-zinc-950 border border-zinc-700 text-[11px] text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-indigo-500"
                    />
                    <button
                      type="submit"
                      disabled={!newTitle.trim() || Boolean(busyTarget)}
                      className="px-2 py-1 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium disabled:opacity-40 cursor-pointer"
                    >
                      {busyTarget === '__new__' ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        'Add'
                      )}
                    </button>
                  </form>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowNewForm(true)}
                    className="w-full inline-flex items-center justify-center gap-1 py-1.5 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-[11px] font-medium text-indigo-300 cursor-pointer transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>New {entityType} Section &amp; Add</span>
                  </button>
                )}
              </div>
            )}

            {error && (
              <div className="px-2 py-1.5 rounded-md bg-red-950/50 border border-red-800/60 text-[11px] text-red-200">
                {error}
              </div>
            )}
          </div>,
          document.body
        )}
    </>
  );
};
