import fs from 'fs';
import { getCivitaiHeaders } from './civitaiHttpClient.ts';
import {
  formatNetworkError,
  getSafeHostLabel,
  putPartViaNodeStream,
  resolveMultipartChunkSize,
  type PutPartOptions,
  type PutPartResult,
} from './civitaiMultipartUploader.ts';

import type { CivitaiDomain } from '../../../../shared/apiTypes.ts';
import { isAbortError } from '../../../../shared/errorUtils.ts';

const CIVITAI_BASE_URL = 'https://civitai.com';
const CIVITAI_RED_BASE_URL = 'https://civitai.red';
const UPLOAD_CONTROL_TIMEOUT_MS = 30_000;

export interface CivitaiTrpcClientDeps {
  fetchFn?: typeof fetch;
  putPartFn?: (options: PutPartOptions) => Promise<PutPartResult>;
  timeoutMs?: number;
  domain?: CivitaiDomain;
}

export class CivitaiTrpcError extends Error {
  readonly status: number;
  constructor(message: string, status = 500) {
    super(message);
    this.name = 'CivitaiTrpcError';
    this.status = status;
  }
}

/** Validates that a presigned S3/B2 part URL uses HTTPS and does not target local/private addresses. */
export function assertSafePresignedUploadUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new CivitaiTrpcError('Civitai returned an invalid presigned upload URL.', 502);
  }
  if (parsed.protocol !== 'https:') {
    throw new CivitaiTrpcError('Presigned upload URL must use HTTPS.', 502);
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.local') ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  ) {
    throw new CivitaiTrpcError('Refused presigned upload URL pointing to a private host.', 502);
  }
  return parsed.toString();
}

function extractTrpcErrorMessage(raw: any, fallback: string): string {
  const errObj = raw?.error?.json ?? raw?.error ?? raw;
  const rawMsg = typeof errObj?.message === 'string' ? errObj.message.trim() : '';
  if (!rawMsg) return fallback;

  // Civitai sometimes encodes Zod validation arrays as JSON inside error.message
  if (rawMsg.startsWith('[') && rawMsg.endsWith(']')) {
    try {
      const issues = JSON.parse(rawMsg);
      if (Array.isArray(issues) && issues.length > 0) {
        const summary = issues
          .slice(0, 3)
          .map((i: any) => {
            const field = Array.isArray(i?.path) && i.path.length > 0 ? `${i.path.join('.')}: ` : '';
            return `${field}${i?.message || 'Invalid value'}`;
          })
          .join('; ');
        if (summary) return summary;
      }
    } catch {
      // Keep raw message if not JSON
    }
  }
  return rawMsg;
}

function unwrapTrpcResult<T>(raw: any): T {
  const data = raw?.result?.data;
  if (data && typeof data === 'object' && 'json' in data) {
    return data.json as T;
  }
  return data as T;
}

export interface MultipartUploadResult {
  url: string;
  bucket: string;
  key: string;
  backend?: string;
  sizeKB: number;
}

/**
 * Thin Bearer-authenticated Civitai tRPC and S3/B2 multipart upload client.
 * Keeps the API key strictly server-side and streams model files in bounded chunks.
 */
export class CivitaiTrpcClient {
  private readonly apiKey: string;
  private readonly fetchFn: typeof fetch;
  private readonly hasCustomFetchFn: boolean;
  private readonly putPartFn?: (options: PutPartOptions) => Promise<PutPartResult>;
  private readonly timeoutMs: number;
  private readonly domain: CivitaiDomain;
  private readonly baseUrl: string;

  constructor(apiKey: string, deps?: CivitaiTrpcClientDeps) {
    const cleanKey = (apiKey || '').trim();
    if (!cleanKey) {
      throw new CivitaiTrpcError('CIVITAI_API_KEY is not configured.', 400);
    }
    this.apiKey = cleanKey;
    this.hasCustomFetchFn = Boolean(deps?.fetchFn);
    this.fetchFn = deps?.fetchFn ?? fetch;
    this.putPartFn = deps?.putPartFn;
    this.timeoutMs = deps?.timeoutMs ?? 20_000;
    this.domain = deps?.domain === 'civitai.red' ? 'civitai.red' : 'civitai.com';
    this.baseUrl = this.domain === 'civitai.red' ? CIVITAI_RED_BASE_URL : CIVITAI_BASE_URL;
  }

  getDomain(): CivitaiDomain {
    return this.domain;
  }

  private buildHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      ...getCivitaiHeaders(),
      Authorization: `Bearer ${this.apiKey}`,
      Accept: 'application/json',
      ...(extra || {}),
    };
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number,
    contextLabel: string
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await this.fetchFn(url, { ...init, signal: controller.signal });
    } catch (err: unknown) {
      if (isAbortError(err) || controller.signal.aborted) {
        throw new CivitaiTrpcError(
          `${contextLabel} timed out after ${Math.round(timeoutMs / 1000)}s.`,
          504
        );
      }
      throw new CivitaiTrpcError(
        `${contextLabel} failed: ${formatNetworkError(err, 'network error')}`,
        502
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async query<T = any>(
    procedure: string,
    input: Record<string, unknown> = {},
    superjsonMeta?: Record<string, unknown>
  ): Promise<T> {
    const envelope = superjsonMeta ? { json: input, meta: superjsonMeta } : { json: input };
    const url = `${this.baseUrl}/api/trpc/${procedure}?input=${encodeURIComponent(
      JSON.stringify(envelope)
    )}`;
    const res = await this.fetchWithTimeout(
      url,
      { method: 'GET', headers: this.buildHeaders() },
      this.timeoutMs,
      `Civitai ${procedure}`
    );
    const parsed = await res.json().catch(() => null);
    if (!res.ok || parsed?.error) {
      throw new CivitaiTrpcError(
        extractTrpcErrorMessage(parsed, `Civitai ${procedure} failed (HTTP ${res.status})`),
        res.status
      );
    }
    return unwrapTrpcResult<T>(parsed);
  }

  async mutate<T = any>(
    procedure: string,
    input: Record<string, unknown>,
    superjsonMeta?: Record<string, unknown>
  ): Promise<T> {
    const envelope = superjsonMeta ? { json: input, meta: superjsonMeta } : { json: input };
    const url = `${this.baseUrl}/api/trpc/${procedure}`;
    const res = await this.fetchWithTimeout(
      url,
      {
        method: 'POST',
        headers: this.buildHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(envelope),
      },
      this.timeoutMs,
      `Civitai ${procedure}`
    );
    const parsed = await res.json().catch(() => null);
    if (!res.ok || parsed?.error) {
      throw new CivitaiTrpcError(
        extractTrpcErrorMessage(parsed, `Civitai ${procedure} failed (HTTP ${res.status})`),
        res.status
      );
    }
    return unwrapTrpcResult<T>(parsed);
  }

  /** Fallback part PUT using an injected mock fetchFn during unit tests. */
  private async putPartViaMockFetch(params: {
    partUrl: string;
    filePath: string;
    offset: number;
    length: number;
    partNumber: number;
    totalParts: number;
  }): Promise<PutPartResult> {
    const { partUrl, filePath, offset, length, partNumber, totalParts } = params;
    const fh = await fs.promises.open(filePath, 'r');
    try {
      const buffer = Buffer.allocUnsafe(length);
      const { bytesRead } = await fh.read(buffer, 0, length, offset);
      const slice = bytesRead === length ? buffer : buffer.subarray(0, bytesRead);
      const putRes = await this.fetchFn(partUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: slice,
      });
      if (!putRes.ok) {
        throw new Error(`Part ${partNumber}/${totalParts} failed (HTTP ${putRes.status})`);
      }
      const etag = putRes.headers.get('etag') || putRes.headers.get('ETag');
      if (!etag) {
        throw new Error(`Part ${partNumber}/${totalParts} did not return an ETag header`);
      }
      return { etag, bytesSent: bytesRead };
    } catch (err) {
      throw new Error(
        `Part ${partNumber}/${totalParts} upload to ${getSafeHostLabel(partUrl)} failed: ${formatNetworkError(
          err,
          'network error'
        )}`
      );
    } finally {
      await fh.close();
    }
  }

  /**
   * Streams a local model file to Civitai via `/api/upload` presigned multipart PUTs
   * and finalizes via `/api/upload/complete`, aborting cleanly on any part error.
   */
  async uploadModelFileMultipart(params: {
    filePath: string;
    filename: string;
    fileSize: number;
    onProgress?: (bytesUploaded: number, totalBytes: number) => void;
    onStatus?: (detail: string) => void;
  }): Promise<MultipartUploadResult> {
    const { filePath, filename, fileSize, onProgress, onStatus } = params;
    if (!Number.isFinite(fileSize) || fileSize <= 0) {
      throw new CivitaiTrpcError('Model file is empty or unreadable.', 400);
    }

    onStatus?.(`Requesting upload session for ${filename}`);
    const startRes = await this.fetchWithTimeout(
      `${this.baseUrl}/api/upload`,
      {
        method: 'POST',
        headers: this.buildHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          filename: encodeURIComponent(filename),
          type: 'model',
          size: fileSize,
          mimeType: 'application/octet-stream',
        }),
      },
      UPLOAD_CONTROL_TIMEOUT_MS,
      'Civitai /api/upload session request'
    );

    const session = (await startRes.json().catch(() => null)) as {
      urls?: Array<{ url: string; partNumber: number }>;
      bucket?: string;
      key?: string;
      uploadId?: string;
      backend?: string;
      chunkSize?: number;
      error?: string;
    } | null;

    if (
      !startRes.ok ||
      !session ||
      session.error ||
      !Array.isArray(session.urls) ||
      session.urls.length === 0 ||
      !session.bucket ||
      !session.key
    ) {
      throw new CivitaiTrpcError(
        session?.error || `Failed to start Civitai model file upload (HTTP ${startRes.status}).`,
        startRes.status
      );
    }

    const { bucket, key, uploadId, backend } = session;
    const sortedParts = [...session.urls].sort((a, b) => a.partNumber - b.partNumber);
    const chunkSize = resolveMultipartChunkSize(fileSize, session.chunkSize, sortedParts.length);
    const activeParts = sortedParts.filter((p) => (p.partNumber - 1) * chunkSize < fileSize);
    const totalParts = activeParts.length;
    const firstHost = activeParts[0] ? getSafeHostLabel(activeParts[0].url) : 'unknown';

    console.info(
      `[CivitaiModelUpload] Multipart session ready for "${filename}": ${totalParts} part(s), ${(
        chunkSize /
        (1024 * 1024)
      ).toFixed(1)} MB chunks, host=${firstHost}, backend=${backend || 'default'}`
    );

    const completedParts: Array<{ ETag: string; PartNumber: number }> = [];
    const useMockFetchForParts = this.hasCustomFetchFn && !this.putPartFn;
    const partUploader = this.putPartFn ?? putPartViaNodeStream;
    let completedBytes = 0;

    try {
      for (let idx = 0; idx < activeParts.length; idx++) {
        const part = activeParts[idx];
        const partUrl = assertSafePresignedUploadUrl(part.url);
        const offset = (part.partNumber - 1) * chunkSize;
        const length = Math.min(chunkSize, fileSize - offset);
        const partIndex = idx + 1;

        onStatus?.(`Uploading ${filename} — part ${partIndex}/${totalParts}`);

        let result: PutPartResult | null = null;
        let lastErr: Error | null = null;
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            if (attempt > 1) {
              onProgress?.(completedBytes, fileSize);
              onStatus?.(
                `Retrying ${filename} — part ${partIndex}/${totalParts} (attempt ${attempt}/3)`
              );
            }

            result = useMockFetchForParts
              ? await this.putPartViaMockFetch({
                  partUrl,
                  filePath,
                  offset,
                  length,
                  partNumber: partIndex,
                  totalParts,
                })
              : await partUploader({
                  url: partUrl,
                  filePath,
                  offset,
                  length,
                  partNumber: partIndex,
                  totalParts,
                  forceIpv4: attempt >= 2,
                  onPartBytesSent: (sentInPart) => {
                    onProgress?.(completedBytes + sentInPart, fileSize);
                  },
                });
            break;
          } catch (err: unknown) {
            lastErr = err instanceof Error ? err : new Error(formatNetworkError(err, 'upload error'));
            console.warn(
              `[CivitaiModelUpload] Part ${partIndex}/${totalParts} attempt ${attempt}/3 failed: ${lastErr.message}`
            );
            if (attempt < 3) {
              await new Promise((r) => setTimeout(r, attempt * 1000));
            }
          }
        }

        if (!result) {
          throw new CivitaiTrpcError(
            lastErr?.message || `Failed to upload file chunk #${part.partNumber}.`,
            502
          );
        }

        completedParts.push({ ETag: result.etag, PartNumber: part.partNumber });
        completedBytes += result.bytesSent;
        onProgress?.(completedBytes, fileSize);
      }
    } catch (err) {
      // Best-effort abort so Civitai doesn't keep an orphaned multipart session open
      if (uploadId) {
        await this.fetchWithTimeout(
          `${this.baseUrl}/api/upload/abort`,
          {
            method: 'POST',
            headers: this.buildHeaders({ 'Content-Type': 'application/json' }),
            body: JSON.stringify({ bucket, key, uploadId, backend }),
          },
          15_000,
          'Civitai /api/upload/abort'
        ).catch(() => {});
      }
      throw err;
    }

    onStatus?.(`Finalizing upload for ${filename}`);
    const completeRes = await this.fetchWithTimeout(
      `${this.baseUrl}/api/upload/complete`,
      {
        method: 'POST',
        headers: this.buildHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          bucket,
          key,
          type: 'model',
          uploadId,
          parts: completedParts,
          backend,
        }),
      },
      UPLOAD_CONTROL_TIMEOUT_MS,
      'Civitai /api/upload/complete'
    );

    const completePayload = await completeRes.json().catch(() => null);
    if (!completeRes.ok) {
      const msg =
        (completePayload && typeof completePayload === 'object' && completePayload.error) ||
        `Failed to finalize Civitai file upload (HTTP ${completeRes.status}).`;
      throw new CivitaiTrpcError(String(msg), completeRes.status);
    }

    // Civitai's own multipart-upload client uses the first presigned part URL stripped of
    // its query string because Backblaze B2's CompleteMultipartUpload Location can omit the
    // protocol (or return null on idempotent retries), which fails modelFile.create's z.url().
    const unsignedPartUrl = sortedParts[0]?.url ? sortedParts[0].url.split('?')[0] : null;
    const rawCompleteUrl =
      typeof completePayload === 'string'
        ? completePayload
        : typeof completePayload?.Location === 'string'
        ? completePayload.Location
        : typeof completePayload?.url === 'string'
        ? completePayload.url
        : null;

    const isValidHttpsUrl = (candidate: string | null): candidate is string => {
      if (!candidate || /\s/.test(candidate)) return false;
      try {
        const parsed = new URL(candidate);
        return parsed.protocol === 'https:';
      } catch {
        return false;
      }
    };

    const resolvedUrl = isValidHttpsUrl(rawCompleteUrl)
      ? rawCompleteUrl
      : isValidHttpsUrl(unsignedPartUrl)
      ? unsignedPartUrl
      : null;

    if (!resolvedUrl) {
      throw new CivitaiTrpcError('Civitai upload completion did not yield a valid HTTPS file URL.', 502);
    }

    return {
      url: resolvedUrl,
      bucket,
      key,
      backend,
      sizeKB: Math.max(1, Math.round(fileSize / 1024)),
    };
  }
}
