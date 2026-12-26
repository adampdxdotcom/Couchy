import type {
  CivitaiPromoteCadenceMode,
  CivitaiPromotePlannedSlot,
} from './civitaiPromoteTypes.ts';

const MIN_LEAD_MS = 15 * 60 * 1000; // 15-minute safety lead over Civitai's 10-minute minimum
const MAX_POSTS_PER_BATCH = 50;
const MAX_IMAGES_PER_POST = 20;

export interface BuildPromoteDripSlotsParams {
  imageIds: number[];
  imagesPerPost: number;
  /** Local YYYY-MM-DD start date */
  startDate: string;
  /** Local HH:MM (24h) posting time */
  timeOfDay: string;
  cadenceMode: CivitaiPromoteCadenceMode;
  intervalDays: number;
  /** Selected weekdays when cadenceMode === 'weekdays' (0 = Sun .. 6 = Sat) */
  weekdays: number[];
  maxPostsPerDay: number;
  skipOccupiedDays: boolean;
  occupiedDayKeys: string[];
  titleTemplate: string;
  modelName: string;
  detail: string;
  tags: string[];
  nowMs?: number;
}

/** Formats a Date into local YYYY-MM-DD day key. */
export function formatLocalYmd(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** Parses YYYY-MM-DD and HH:MM into a local Date instance. */
function parseLocalDateTime(ymd: string, hhmm: string): Date {
  const [yRaw, mRaw, dRaw] = ymd.split('-').map(Number);
  const [hRaw, minRaw] = hhmm.split(':').map(Number);
  const now = new Date();
  const y = Number.isInteger(yRaw) && yRaw >= 2020 ? yRaw : now.getFullYear();
  const m = Number.isInteger(mRaw) && mRaw >= 1 && mRaw <= 12 ? mRaw - 1 : now.getMonth();
  const d = Number.isInteger(dRaw) && dRaw >= 1 && dRaw <= 31 ? dRaw : now.getDate();
  const h = Number.isInteger(hRaw) && hRaw >= 0 && hRaw <= 23 ? hRaw : 18;
  const min = Number.isInteger(minRaw) && minRaw >= 0 && minRaw <= 59 ? minRaw : 0;
  return new Date(y, m, d, h, min, 0, 0);
}

/** Expands `{model}`, `{n}`, and `{total}` tokens in a batch post title template. */
export function renderPromotePostTitle(
  template: string,
  modelName: string,
  slotNumber: number,
  totalSlots: number
): string {
  const base = template.trim() || '{model} — Set {n}';
  return base
    .replace(/\{model\}/gi, modelName.trim() || 'Model')
    .replace(/\{n\}/gi, String(slotNumber))
    .replace(/\{total\}/gi, String(totalSlots))
    .trim()
    .slice(0, 120);
}

/**
 * Deterministically partitions ordered image IDs into grouped post slots and assigns
 * staggered future timestamps respecting interval/weekday cadence and optional collision skipping.
 */
export function buildPromoteDripSlots(
  params: BuildPromoteDripSlotsParams
): CivitaiPromotePlannedSlot[] {
  const cleanIds = params.imageIds.filter((id) => Number.isInteger(id) && id > 0);
  if (cleanIds.length === 0) return [];

  const perPost = Math.max(1, Math.min(MAX_IMAGES_PER_POST, Math.round(params.imagesPerPost || 4)));
  const intervalDays = Math.max(1, Math.min(30, Math.round(params.intervalDays || 2)));
  const maxPerDay = Math.max(1, Math.min(5, Math.round(params.maxPostsPerDay || 1)));
  const occupiedSet = new Set(params.occupiedDayKeys);
  const nowMs = params.nowMs ?? Date.now();
  const minAllowedMs = nowMs + MIN_LEAD_MS;

  // Partition images into ordered groups (capped at MAX_POSTS_PER_BATCH)
  const groups: number[][] = [];
  for (let i = 0; i < cleanIds.length && groups.length < MAX_POSTS_PER_BATCH; i += perPost) {
    groups.push(cleanIds.slice(i, i + perPost));
  }
  const totalSlots = groups.length;

  const weekdaySet = new Set(
    (params.weekdays.length > 0 ? params.weekdays : [1, 3, 5]).filter(
      (w) => Number.isInteger(w) && w >= 0 && w <= 6
    )
  );
  if (weekdaySet.size === 0) {
    weekdaySet.add(1);
  }

  const cursor = parseLocalDateTime(params.startDate, params.timeOfDay);
  const planned: CivitaiPromotePlannedSlot[] = [];

  const isEligibleDay = (candidate: Date): boolean => {
    if (params.cadenceMode === 'weekdays' && !weekdaySet.has(candidate.getDay())) {
      return false;
    }
    if (params.skipOccupiedDays && occupiedSet.has(formatLocalYmd(candidate))) {
      return false;
    }
    return true;
  };

  let usedOnCurrentDay = 0;
  let guardDays = 0;

  for (let idx = 0; idx < groups.length; idx++) {
    // Advance cursor to the next eligible date with remaining daily capacity
    while (guardDays < 730) {
      const slotTime = new Date(cursor.getTime() + usedOnCurrentDay * 60 * 60 * 1000);
      const dayOk = isEligibleDay(cursor);
      const timeOk = slotTime.getTime() >= minAllowedMs;
      const capOk = usedOnCurrentDay < maxPerDay;

      if (dayOk && timeOk && capOk) {
        const localDayKey = formatLocalYmd(slotTime);
        planned.push({
          slotIndex: idx,
          imageIds: groups[idx],
          scheduledAt: slotTime.toISOString(),
          localDayKey,
          title: renderPromotePostTitle(params.titleTemplate, params.modelName, idx + 1, totalSlots),
          detail: params.detail.trim(),
          tags: params.tags,
          hasDateCollision: occupiedSet.has(localDayKey),
        });
        usedOnCurrentDay += 1;

        if (usedOnCurrentDay >= maxPerDay) {
          cursor.setDate(cursor.getDate() + (params.cadenceMode === 'interval' ? intervalDays : 1));
          usedOnCurrentDay = 0;
        }
        break;
      }

      // Move to the next calendar day if today's time passed, day is ineligible, or daily cap reached
      cursor.setDate(cursor.getDate() + 1);
      usedOnCurrentDay = 0;
      guardDays += 1;
    }
  }

  return planned;
}

/** Fisher-Yates shuffle returning a new array without mutating the input. */
export function shuffleImageIds(ids: number[]): number[] {
  const copy = [...ids];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}
