import type { CharacterProfile } from '../../../shared/types.ts';
import type { CivitaiLocalLoraUploadCandidate } from '../../../shared/civitaiUploadTypes.ts';

/** Formats byte counts into a compact tabular-friendly string (e.g. "148.4 MB"). */
export function formatFileSize(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return '—';
  }
  if (bytes === 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** Splits a comma-separated string into unique, trimmed non-empty entries. */
export function parseCommaList(input: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of input.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

/** Formats a Date or ISO string for an HTML `datetime-local` input in local timezone. */
export function toDateTimeLocalValue(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return [
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    `${pad(date.getHours())}:${pad(date.getMinutes())}`,
  ].join('T');
}

/** Returns a default future schedule value (2 hours from now, rounded to 15 min). */
export function getDefaultScheduleLocalValue(): string {
  const d = new Date(Date.now() + 2 * 60 * 60 * 1000);
  d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
  return toDateTimeLocalValue(d);
}

/** Converts a `datetime-local` input string to an ISO UTC string if valid. */
export function localDateTimeToIso(localValue: string): string | null {
  if (!localValue.trim()) return null;
  const parsed = new Date(localValue);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

/** Formats an ISO timestamp into a concise local date & time string. */
export function formatDateTimeLabel(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** Derives a clean model title from a local LoRA candidate (preferring linked character or nickname). */
export function deriveDefaultModelName(lora: CivitaiLocalLoraUploadCandidate): string {
  if (lora.linkedCharacter?.name?.trim()) return lora.linkedCharacter.name.trim();
  if (lora.nickname?.trim()) return lora.nickname.trim();
  const base = lora.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
  return base || lora.filename;
}

/** Derives a clean initial version name (e.g. "v1.0" or extracted version suffix). */
export function deriveDefaultVersionName(lora: CivitaiLocalLoraUploadCandidate): string {
  const match = lora.filename.match(/(?:^|[\s._-])(v\d+(?:\.\d+)*)(?:[\s._-]|$)/i);
  if (match?.[1]) return match[1].toLowerCase();
  return 'v1.0';
}

/** Returns true if a local LoRA already has a Civitai model/version association. */
export function isLoraAlreadyOnCivitai(lora: CivitaiLocalLoraUploadCandidate): boolean {
  return Boolean(
    lora.isOwnCivitaiUpload || lora.civitaiId || lora.civitaiVersionId || lora.civitaiUrl
  );
}

/** Resolves the best portrait image URL and crop metadata for a local LoRA candidate. */
export function resolveLoraPortrait(
  lora: CivitaiLocalLoraUploadCandidate,
  charactersById: Map<number, CharacterProfile>
): { src: string | null; crop: CharacterProfile['portraitCrop'] } {
  const linkedId = lora.linkedCharacter?.id ?? null;
  const profile = linkedId !== null ? charactersById.get(linkedId) : undefined;
  if (profile?.portraitThumbnailUrl) {
    return {
      src: profile.portraitThumbnailUrl,
      crop: profile.portraitCrop ?? null,
    };
  }
  const portraitImageId = lora.linkedCharacter?.portraitImageId ?? profile?.portraitImageId ?? null;
  if (portraitImageId) {
    return {
      src: `/api/images/${portraitImageId}/thumbnail`,
      crop: profile?.portraitCrop ?? null,
    };
  }
  return { src: null, crop: null };
}
