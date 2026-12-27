import fs from 'fs';
import http from 'http';
import https from 'https';

const DEFAULT_CHUNK_SIZE = 25 * 1024 * 1024; // 25 MB fallback
const CIVITAI_STANDARD_CHUNK_SIZE = 100 * 1024 * 1024; // 100 MB standard S3/B2 part size
const STREAM_SLICE_BYTES = 256 * 1024; // 256 KB slices for smooth progress + low RAM
const PROGRESS_THROTTLE_MS = 250;

export interface PutPartOptions {
  url: string;
  filePath: string;
  offset: number;
  length: number;
  partNumber: number;
  totalParts: number;
  forceIpv4?: boolean;
  connectTimeoutMs?: number;
  inactivityTimeoutMs?: number;
  responseTimeoutMs?: number;
  onPartBytesSent?: (bytesSent: number) => void;
}

export interface PutPartResult {
  etag: string;
  bytesSent: number;
}

/** Extracts only the safe hostname from a presigned URL (never leaks signed query tokens). */
export function getSafeHostLabel(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname;
  } catch {
    return 'storage-host';
  }
}

/** Formats Node fetch/Undici/socket errors by unwrapping nested `err.cause` details. */
export function formatNetworkError(err: unknown, fallback: string): string {
  if (!err || typeof err !== 'object') {
    return typeof err === 'string' && err.trim() ? err.trim() : fallback;
  }

  const root = err as any;
  const messages: string[] = [];
  const codes: string[] = [];
  let cursor: any = root;
  const seen = new Set<any>();

  while (cursor && typeof cursor === 'object' && !seen.has(cursor)) {
    seen.add(cursor);
    if (typeof cursor.code === 'string' && cursor.code.trim() && !codes.includes(cursor.code.trim())) {
      codes.push(cursor.code.trim());
    }
    if (typeof cursor.message === 'string' && cursor.message.trim()) {
      const msg = cursor.message.trim();
      if (!messages.includes(msg)) messages.push(msg);
    }
    cursor = cursor.cause;
  }

  // Prefer the most specific inner message over Node's generic "fetch failed"
  const specificMsg =
    messages.find((m) => m.toLowerCase() !== 'fetch failed') || messages[0] || fallback;
  if (codes.length > 0 && !specificMsg.includes(codes[0])) {
    return `${specificMsg} (${codes[0]})`;
  }
  return specificMsg;
}

/**
 * Resolves the multipart chunk size so offsets always match Civitai's presigned part count
 * even if `/api/upload` omits `chunkSize` from its JSON response.
 */
export function resolveMultipartChunkSize(
  fileSize: number,
  sessionChunkSize: unknown,
  partCount: number
): number {
  if (typeof sessionChunkSize === 'number' && Number.isFinite(sessionChunkSize) && sessionChunkSize > 0) {
    return Math.floor(sessionChunkSize);
  }
  if (partCount <= 1) {
    return Math.max(1, fileSize);
  }
  if (Math.ceil(fileSize / CIVITAI_STANDARD_CHUNK_SIZE) === partCount) {
    return CIVITAI_STANDARD_CHUNK_SIZE;
  }
  if (Math.ceil(fileSize / DEFAULT_CHUNK_SIZE) === partCount) {
    return DEFAULT_CHUNK_SIZE;
  }
  return Math.ceil(fileSize / partCount);
}

/** Extracts a readable message from S3/B2 XML error responses without dumping huge HTML/XML. */
function extractStorageErrorSnippet(body: string): string {
  const trimmed = body.trim();
  if (!trimmed) return '';
  const xmlMsg = trimmed.match(/<Message>([^<]+)<\/Message>/i)?.[1]?.trim();
  const xmlCode = trimmed.match(/<Code>([^<]+)<\/Code>/i)?.[1]?.trim();
  if (xmlCode && xmlMsg) return `${xmlCode}: ${xmlMsg}`;
  if (xmlMsg) return xmlMsg;
  return trimmed.replace(/\s+/g, ' ').slice(0, 180);
}

/**
 * Streams a single multipart chunk directly from disk via Node's native `https.request`
 * (or `http.request` for local test servers), reporting live byte progress and enforcing
 * socket inactivity/connect/response timeouts instead of Undici's fixed 5-minute headersTimeout.
 */
export function putPartViaNodeStream(options: PutPartOptions): Promise<PutPartResult> {
  const {
    url,
    filePath,
    offset,
    length,
    partNumber,
    totalParts,
    forceIpv4 = false,
    connectTimeoutMs = 30_000,
    inactivityTimeoutMs = 60_000,
    responseTimeoutMs = 60_000,
    onPartBytesSent,
  } = options;

  const parsed = new URL(url);
  const hostLabel = parsed.hostname;
  const transport = parsed.protocol === 'http:' ? http : https;

  return new Promise<PutPartResult>((resolve, reject) => {
    let settled = false;
    let bytesReadFromDisk = 0;
    let baselineSocketBytes = 0;
    let lastReportedBytes = 0;
    let lastReportTime = 0;
    let streamFinished = false;
    let connectTimer: ReturnType<typeof setTimeout> | null = null;
    let inactivityTimer: ReturnType<typeof setTimeout> | null = null;
    let responseTimer: ReturnType<typeof setTimeout> | null = null;
    let fileStream: fs.ReadStream | null = null;

    const clearAllTimers = () => {
      if (connectTimer) clearTimeout(connectTimer);
      if (inactivityTimer) clearTimeout(inactivityTimer);
      if (responseTimer) clearTimeout(responseTimer);
      connectTimer = null;
      inactivityTimer = null;
      responseTimer = null;
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      clearAllTimers();
      fileStream?.destroy();
      req.destroy();
      reject(err);
    };

    const reportProgress = (sentBytes: number, force = false) => {
      const clamped = Math.max(0, Math.min(length, sentBytes));
      const now = Date.now();
      if (force || (clamped > lastReportedBytes && now - lastReportTime >= PROGRESS_THROTTLE_MS)) {
        lastReportedBytes = clamped;
        lastReportTime = now;
        onPartBytesSent?.(clamped);
      }
    };

    const resetInactivityTimer = () => {
      if (inactivityTimer) clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(() => {
        const sentMb = (lastReportedBytes / (1024 * 1024)).toFixed(1);
        fail(
          new Error(
            `Part ${partNumber}/${totalParts} stalled uploading to ${hostLabel} (no socket activity for ${Math.round(
              inactivityTimeoutMs / 1000
            )}s after ${sentMb} MB sent)`
          )
        );
      }, inactivityTimeoutMs);
    };

    const req = transport.request(
      parsed,
      {
        method: 'PUT',
        ...(forceIpv4 ? { family: 4 } : { autoSelectFamily: true, autoSelectFamilyAttemptTimeout: 1000 }),
        headers: {
          'Content-Type': 'application/octet-stream',
          'Content-Length': String(length),
        },
      },
      (res) => {
        if (responseTimer) clearTimeout(responseTimer);
        if (inactivityTimer) clearTimeout(inactivityTimer);

        const chunks: Buffer[] = [];
        let collectedBytes = 0;
        res.on('data', (chunk: Buffer) => {
          if (collectedBytes < 4096) {
            chunks.push(chunk);
            collectedBytes += chunk.length;
          }
        });
        res.on('end', () => {
          if (settled) return;
          const status = res.statusCode || 0;
          if (status < 200 || status >= 300) {
            const snippet = extractStorageErrorSnippet(Buffer.concat(chunks).toString('utf8'));
            fail(
              new Error(
                `Part ${partNumber}/${totalParts} rejected by ${hostLabel} (HTTP ${status}${
                  snippet ? `: ${snippet}` : ''
                })`
              )
            );
            return;
          }

          const rawEtag = res.headers.etag;
          const etag = Array.isArray(rawEtag) ? rawEtag[0] : rawEtag;
          if (!etag) {
            fail(new Error(`Part ${partNumber}/${totalParts} did not return an ETag header`));
            return;
          }

          settled = true;
          clearAllTimers();
          reportProgress(length, true);
          resolve({ etag, bytesSent: length });
        });
        res.on('error', (err) => {
          fail(
            new Error(
              `Part ${partNumber}/${totalParts} response error from ${hostLabel}: ${formatNetworkError(
                err,
                'socket error'
              )}`
            )
          );
        });
      }
    );

    connectTimer = setTimeout(() => {
      fail(
        new Error(
          `Timed out connecting to ${hostLabel} for part ${partNumber}/${totalParts} after ${Math.round(
            connectTimeoutMs / 1000
          )}s`
        )
      );
    }, connectTimeoutMs);

    const startFileStreaming = () => {
      if (settled || fileStream) return;
      fileStream = fs.createReadStream(filePath, {
        start: offset,
        end: offset + length - 1,
        highWaterMark: STREAM_SLICE_BYTES,
      });

      fileStream.on('data', (chunk: Buffer | string) => {
        if (settled) return;
        const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
        bytesReadFromDisk += buf.length;
        resetInactivityTimer();
        const canContinue = req.write(buf);
        reportProgress(bytesReadFromDisk);
        if (!canContinue) {
          fileStream?.pause();
          req.once('drain', () => {
            if (!settled) {
              resetInactivityTimer();
              fileStream?.resume();
            }
          });
        }
      });

      fileStream.on('end', () => {
        if (settled) return;
        streamFinished = true;
        reportProgress(bytesReadFromDisk, true);
        req.once('finish', () => {
          if (settled) return;
          if (inactivityTimer) {
            clearTimeout(inactivityTimer);
            inactivityTimer = null;
          }
          responseTimer = setTimeout(() => {
            fail(
              new Error(
                `Timed out waiting for ${hostLabel} confirmation after uploading part ${partNumber}/${totalParts}`
              )
            );
          }, responseTimeoutMs);
        });
        req.end();
      });

      fileStream.on('error', (err) => {
        fail(
          new Error(
            `Failed reading local model file for part ${partNumber}/${totalParts}: ${formatNetworkError(
              err,
              'read error'
            )}`
          )
        );
      });
    };

    req.on('socket', (socket) => {
      const onConnected = () => {
        if (settled) return;
        if (connectTimer) {
          clearTimeout(connectTimer);
          connectTimer = null;
        }
        baselineSocketBytes = socket.bytesWritten || 0;
        resetInactivityTimer();
        startFileStreaming();
      };

      const readyEvent = parsed.protocol === 'https:' ? 'secureConnect' : 'connect';
      if (!socket.connecting) {
        onConnected();
      } else {
        socket.once(readyEvent, onConnected);
      }

      // Reset inactivity timer whenever the OS actually flushes bytes to the remote peer
      socket.on('drain', () => {
        if (!settled && !streamFinished) {
          const flushed = Math.max(0, (socket.bytesWritten || 0) - baselineSocketBytes);
          reportProgress(Math.min(bytesReadFromDisk, flushed));
          resetInactivityTimer();
        }
      });
    });

    req.on('error', (err) => {
      const sentMb = (lastReportedBytes / (1024 * 1024)).toFixed(1);
      fail(
        new Error(
          `Part ${partNumber}/${totalParts} upload to ${hostLabel} failed after ${sentMb} MB: ${formatNetworkError(
            err,
            'network error'
          )}`
        )
      );
    });
  });
}
