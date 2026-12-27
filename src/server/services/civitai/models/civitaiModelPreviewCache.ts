import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import { appConfig } from '../../../config.ts';

export interface StoredPreviewImageEntry {
  filename: string;
  width?: number | null;
  height?: number | null;
  sourceUrl?: string | null;
}

const MAX_PREVIEW_IMAGES = 4;

/**
 * Returns and ensures the disk cache directory for model preview thumbnails.
 */
export function getModelsPreviewDir(): string {
  const dir = path.join(appConfig.thumbnailPath, 'models');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/**
 * Safely resolves a cached preview filename inside the models preview directory.
 */
export function resolveSafeModelPreviewPath(filename: string): string | null {
  const safeName = path.basename(String(filename || '').trim());
  if (!safeName || safeName.startsWith('.')) return null;
  const dir = path.resolve(getModelsPreviewDir());
  const target = path.resolve(dir, safeName);
  if (!target.startsWith(dir + path.sep) && target !== dir) {
    return null;
  }
  return target;
}

function toSizedCivitaiUrl(url: string): string {
  if (!url.includes('image.civitai.com')) return url;
  if (/\/width=\d+/i.test(url)) {
    return url.replace(/\/width=\d+/i, '/width=512');
  }
  return url;
}

/**
 * Downloads and caches up to 4 static preview thumbnails locally as compressed WebP files.
 */
export async function cacheModelPreviewImages(
  cacheKey: string,
  sources: { url: string; width?: number | null; height?: number | null }[]
): Promise<StoredPreviewImageEntry[]> {
  if (!sources || sources.length === 0) return [];
  const dir = getModelsPreviewDir();
  const safeKey = cacheKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'model';
  const stored: StoredPreviewImageEntry[] = [];

  for (let i = 0; i < Math.min(MAX_PREVIEW_IMAGES, sources.length); i++) {
    const src = sources[i];
    if (!src?.url) continue;
    const filename = `${safeKey}_${i}.webp`;
    const destPath = path.join(dir, filename);

    if (fs.existsSync(destPath)) {
      try {
        const stat = fs.statSync(destPath);
        if (stat.size > 0) {
          stored.push({
            filename,
            width: src.width ?? null,
            height: src.height ?? null,
            sourceUrl: src.url,
          });
          continue;
        }
      } catch {
        // re-download if stat fails
      }
    }

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 9000);
      const res = await fetch(toSizedCivitaiUrl(src.url), { signal: controller.signal });
      clearTimeout(timer);
      if (!res.ok) continue;

      const contentType = res.headers.get('content-type') || '';
      if (contentType.startsWith('video/')) continue;

      const arrayBuf = await res.arrayBuffer();
      const inputBuf = Buffer.from(arrayBuf);
      if (inputBuf.length === 0) continue;

      const outInfo = await sharp(inputBuf)
        .rotate()
        .resize({ width: 512, height: 512, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 82 })
        .toFile(destPath);

      stored.push({
        filename,
        width: outInfo.width || src.width || null,
        height: outInfo.height || src.height || null,
        sourceUrl: src.url,
      });
    } catch {
      // Skip failing/timeout preview image without failing the rest
    }
  }

  return stored;
}
