import type {
  CivitaiDraftModelItem,
  CivitaiPastScheduledEventItem,
  CivitaiScheduledImagePostItem,
} from '../../../shared/civitaiUploadTypes.ts';
import type {
  CivitaiShowcaseScheduleActionType,
  CivitaiShowcaseScheduleRecord,
  CivitaiShowcaseScheduleStatus,
} from '../../../shared/civitaiShowcaseTypes.ts';

export type ScheduledReleaseKind = 'model' | 'image' | 'showcase';
export type ScheduledDayCategory = 'none' | 'model' | 'image' | 'showcase' | 'both';

export interface CivitaiScheduleFocusTarget {
  postId?: number | null;
  scheduledAt?: string | null;
  token: number;
}

export interface ScheduledReleaseEntry {
  key: string;
  kind: ScheduledReleaseKind;
  label: string;
  iso: string;
  dayKey: string;
  timeLabel: string;
  thumbnailUrl?: string | null;
  imageCount?: number;
  /** Action metadata populated for full schedule side-panel editing & drag-drop rescheduling */
  targetType?: 'model' | 'version';
  modelId?: number;
  versionId?: number | null;
  versionIds?: number[];
  modelType?: string;
  baseModel?: string | null;
  hasFiles?: boolean;
  url?: string;
  wizardUrl?: string;
  civitaiPostId?: number;
  imageId?: number;
  characterName?: string | null;
  filename?: string;
  draftUrl?: string | null;
  publishedUrl?: string | null;
  /** Metadata for Couchy-orchestrated Civitai Showcase schedule jobs */
  showcaseScheduleId?: number;
  showcaseActionType?: CivitaiShowcaseScheduleActionType;
  showcaseStatus?: CivitaiShowcaseScheduleStatus;
  showcaseError?: string | null;
  /** True for past/published items originally scheduled via Couchy (rendered muted, read-only). */
  isPast?: boolean;
}

export interface CalendarCell {
  date: Date;
  dayKey: string;
  dayNumber: number;
  inCurrentMonth: boolean;
  isPast: boolean;
  isToday: boolean;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** Formats a local Date into `YYYY-MM-DD` in the user's local timezone. */
export function toLocalDayKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** Formats a local time label (e.g. "2:30 PM") for tooltip display. */
export function formatLocalTimeLabel(date: Date): string {
  return date.toLocaleTimeString(undefined, {
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** Splits a `YYYY-MM-DDTHH:mm` value into date and time parts with safe fallbacks. */
export function splitDateTimeLocal(value: string): { datePart: string; timePart: string } {
  const [rawDate, rawTime] = value.split('T');
  const dateValid = /^\d{4}-\d{2}-\d{2}$/.test(rawDate || '');
  const timeValid = /^\d{2}:\d{2}/.test(rawTime || '');
  const fallback = new Date();
  return {
    datePart: dateValid ? rawDate : toLocalDayKey(fallback),
    timePart: timeValid ? rawTime.slice(0, 5) : `${pad2(fallback.getHours())}:${pad2(fallback.getMinutes())}`,
  };
}

/** Parses `YYYY-MM-DD` as a local midnight Date (avoiding UTC off-by-one shifts). */
export function parseLocalDayKey(dayKey: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dayKey.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]) - 1;
  const day = Number(match[3]);
  const parsed = new Date(year, month, day, 0, 0, 0, 0);
  if (
    parsed.getFullYear() !== year ||
    parsed.getMonth() !== month ||
    parsed.getDate() !== day
  ) {
    return null;
  }
  return parsed;
}

/** Classifies a calendar day's scheduled entries into none, single kind, or mixed ('both'). */
export function classifyScheduledDay(entries: ScheduledReleaseEntry[]): ScheduledDayCategory {
  let hasModel = false;
  let hasImage = false;
  let hasShowcase = false;
  for (const entry of entries) {
    if (entry.kind === 'image') hasImage = true;
    else if (entry.kind === 'showcase') hasShowcase = true;
    else hasModel = true;
  }
  const kindCount = Number(hasModel) + Number(hasImage) + Number(hasShowcase);
  if (kindCount >= 2) return 'both';
  if (hasModel) return 'model';
  if (hasImage) return 'image';
  if (hasShowcase) return 'showcase';
  return 'none';
}

/**
 * Indexes scheduled Civitai models/versions, image posts, and showcase jobs by local calendar day (`YYYY-MM-DD`).
 * Optionally excludes `excludeKey` (`model-<id>`, `version-<id>`, `post-<id>`, or `showcase-<id>`) when rescheduling.
 */
export function extractScheduledReleasesByDay(
  drafts: CivitaiDraftModelItem[],
  excludeKey?: string | null,
  scheduledImages: CivitaiScheduledImagePostItem[] = [],
  pastEvents: CivitaiPastScheduledEventItem[] = [],
  showcaseSchedules: CivitaiShowcaseScheduleRecord[] = []
): Map<string, ScheduledReleaseEntry[]> {
  const byDay = new Map<string, ScheduledReleaseEntry[]>();
  const seenKeys = new Set<string>();

  const pushEntry = (
    key: string,
    kind: ScheduledReleaseKind,
    label: string,
    iso: string | null,
    extra?: Partial<Omit<ScheduledReleaseEntry, 'key' | 'kind' | 'label' | 'iso' | 'dayKey' | 'timeLabel'>>
  ) => {
    if (!iso || (excludeKey && key === excludeKey) || seenKeys.has(key)) return;
    const parsed = new Date(iso);
    if (Number.isNaN(parsed.getTime())) return;
    seenKeys.add(key);
    const dayKey = toLocalDayKey(parsed);
    const list = byDay.get(dayKey) ?? [];
    list.push({
      key,
      kind,
      label,
      iso,
      dayKey,
      timeLabel: formatLocalTimeLabel(parsed),
      ...(extra ?? {}),
    });
    byDay.set(dayKey, list);
  };

  for (const item of drafts) {
    const modelStatus = item.status.toLowerCase();
    const scheduledVersions = item.versions.filter(
      (v) => v.status.toLowerCase() === 'scheduled' && Boolean(v.publishedAt)
    );
    const totalFiles = item.versions.reduce((sum, v) => sum + v.fileCount, 0);
    const modelBaseMeta = {
      targetType: 'model' as const,
      modelId: item.id,
      versionId: item.versions[0]?.id ?? null,
      versionIds: item.versions.map((v) => v.id),
      modelType: item.type,
      baseModel: item.versions[0]?.baseModel ?? null,
      hasFiles: totalFiles > 0,
      url: item.url,
      wizardUrl: item.wizardUrl,
    };

    if (modelStatus === 'scheduled') {
      if (item.publishedAt) {
        pushEntry(`model-${item.id}`, 'model', item.name, item.publishedAt, modelBaseMeta);
      } else if (scheduledVersions.length > 0) {
        // Civitai's getMyDraftModels stores scheduled dates on modelVersions
        const uniqueDays = new Set(
          scheduledVersions
            .map((v) => new Date(v.publishedAt!))
            .filter((d) => !Number.isNaN(d.getTime()))
            .map((d) => toLocalDayKey(d))
        );
        if (uniqueDays.size <= 1) {
          pushEntry(
            `model-${item.id}`,
            'model',
            item.name,
            scheduledVersions[0].publishedAt,
            modelBaseMeta
          );
        } else {
          for (const ver of scheduledVersions) {
            const versionLabel = ver.name ? `${item.name} (${ver.name})` : item.name;
            pushEntry(`version-${ver.id}`, 'model', versionLabel, ver.publishedAt, {
              targetType: 'version',
              modelId: item.id,
              versionId: ver.id,
              modelType: item.type,
              baseModel: ver.baseModel,
              hasFiles: ver.hasFiles,
              url: item.url,
              wizardUrl: item.wizardUrl,
            });
          }
        }
      } else {
        const anyVersionDate = item.versions.find((v) => Boolean(v.publishedAt))?.publishedAt ?? null;
        pushEntry(`model-${item.id}`, 'model', item.name, anyVersionDate, modelBaseMeta);
      }
      continue;
    }

    // For published or draft models, include any individual versions scheduled for a future date
    for (const ver of scheduledVersions) {
      const versionLabel = ver.name ? `${item.name} (${ver.name})` : item.name;
      pushEntry(`version-${ver.id}`, 'model', versionLabel, ver.publishedAt, {
        targetType: 'version',
        modelId: item.id,
        versionId: ver.id,
        modelType: item.type,
        baseModel: ver.baseModel,
        hasFiles: ver.hasFiles,
        url: item.url,
        wizardUrl: item.wizardUrl,
      });
    }
  }

  for (const imgPost of scheduledImages) {
    const label =
      imgPost.title.trim() ||
      imgPost.characterName?.trim() ||
      imgPost.filename.trim() ||
      `Image Post #${imgPost.civitaiPostId}`;
    pushEntry(`post-${imgPost.civitaiPostId}`, 'image', label, imgPost.scheduledAt, {
      thumbnailUrl: imgPost.thumbnailUrl,
      imageCount: imgPost.imageCount,
      civitaiPostId: imgPost.civitaiPostId,
      imageId: imgPost.imageId,
      characterName: imgPost.characterName,
      filename: imgPost.filename,
      draftUrl: imgPost.draftUrl ?? null,
    });
  }

  for (const past of pastEvents) {
    pushEntry(past.key, past.kind, past.label, past.scheduledAt, {
      isPast: true,
      targetType: past.targetType ?? undefined,
      modelId: past.modelId ?? undefined,
      versionId: past.versionId ?? null,
      modelType: past.modelType ?? undefined,
      baseModel: past.baseModel ?? null,
      url: past.url ?? undefined,
      wizardUrl: past.wizardUrl ?? undefined,
      civitaiPostId: past.civitaiPostId ?? undefined,
      imageId: past.imageId ?? undefined,
      imageCount: past.imageCount,
      thumbnailUrl: past.thumbnailUrl ?? null,
      characterName: past.characterName ?? null,
      filename: past.filename ?? undefined,
      draftUrl: past.draftUrl ?? null,
      publishedUrl: past.publishedUrl ?? null,
    });
  }

  for (const job of showcaseSchedules) {
    if (job.status === 'cancelled') continue;
    pushEntry(`showcase-${job.id}`, 'showcase', job.title, job.scheduledAt, {
      isPast: job.status === 'completed',
      showcaseScheduleId: job.id,
      showcaseActionType: job.actionType,
      showcaseStatus: job.status,
      showcaseError: job.lastError,
    });
  }

  for (const entries of byDay.values()) {
    entries.sort((a, b) => new Date(a.iso).getTime() - new Date(b.iso).getTime());
  }

  return byDay;
}

/** Formats the soft inline conflict notice for a selected calendar day. */
export function formatSameDayScheduleMessage(entries: ScheduledReleaseEntry[]): string | null {
  if (entries.length === 0) return null;
  if (entries.length === 1) {
    return `${entries[0].label} is also scheduled on that day.`;
  }
  if (entries.length === 2) {
    return `${entries[0].label} and ${entries[1].label} are also scheduled on that day.`;
  }
  const extraCount = entries.length - 2;
  return `${entries[0].label}, ${entries[1].label} and ${extraCount} more are also scheduled on that day.`;
}

/** Builds a Sunday-first calendar grid (5 or 6 full weeks) for the given local month. */
export function buildMonthGrid(year: number, monthIndex: number, now: Date = new Date()): CalendarCell[] {
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const todayKey = toLocalDayKey(todayStart);

  const firstOfMonth = new Date(year, monthIndex, 1);
  const startOffset = firstOfMonth.getDay(); // 0 = Sun
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;

  const cells: CalendarCell[] = [];
  for (let i = 0; i < totalCells; i += 1) {
    const cellDate = new Date(year, monthIndex, 1 - startOffset + i, 0, 0, 0, 0);
    const dayKey = toLocalDayKey(cellDate);
    cells.push({
      date: cellDate,
      dayKey,
      dayNumber: cellDate.getDate(),
      inCurrentMonth: cellDate.getMonth() === monthIndex,
      isPast: cellDate.getTime() < todayStart.getTime(),
      isToday: dayKey === todayKey,
    });
  }

  return cells;
}

/**
 * Moves an existing ISO timestamp to `targetDayKey` (`YYYY-MM-DD`) in local time
 * while preserving the item's local hours and minutes (used by drag-and-drop rescheduling).
 */
export function buildRescheduledIsoForDay(originalIso: string, targetDayKey: string): string | null {
  const orig = new Date(originalIso);
  const targetDay = parseLocalDayKey(targetDayKey);
  if (Number.isNaN(orig.getTime()) || !targetDay) return null;
  const moved = new Date(
    targetDay.getFullYear(),
    targetDay.getMonth(),
    targetDay.getDate(),
    orig.getHours(),
    orig.getMinutes(),
    0,
    0
  );
  return Number.isNaN(moved.getTime()) ? null : moved.toISOString();
}
