import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import {
  formatNetworkError,
  putPartViaNodeStream,
  resolveMultipartChunkSize,
} from '../src/server/services/civitai/core/civitaiMultipartUploader.ts';
import { CivitaiTrpcClient } from '../src/server/services/civitai/core/civitaiTrpcClient.ts';

let tmpDir: string;
let sampleFilePath: string;
let sampleBytes: Buffer;
let server: http.Server;
let serverPort: number;
let receivedChunks: Buffer[] = [];
let receivedHeaders: http.IncomingHttpHeaders = {};
let serverMode: 'ok' | 'xml_error' | 'hang_response' = 'ok';

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'couchy-multipart-test-'));
  sampleFilePath = path.join(tmpDir, 'weights.safetensors');
  // 1.2 MB deterministic buffer so multiple 256 KB slices stream cleanly
  sampleBytes = Buffer.alloc(1_200_000);
  for (let i = 0; i < sampleBytes.length; i += 4096) {
    sampleBytes.writeUInt32BE(i, i);
  }
  fs.writeFileSync(sampleFilePath, sampleBytes);

  server = http.createServer((req, res) => {
    receivedChunks = [];
    receivedHeaders = req.headers;
    req.on('data', (chunk: Buffer) => receivedChunks.push(chunk));
    req.on('end', () => {
      if (serverMode === 'hang_response') {
        // Deliberately never respond to test response timeout
        return;
      }
      if (serverMode === 'xml_error') {
        res.writeHead(403, { 'Content-Type': 'application/xml' });
        res.end(
          '<Error><Code>SignatureDoesNotMatch</Code><Message>Request signature mismatch</Message></Error>'
        );
        return;
      }
      res.writeHead(200, { ETag: '"stream-etag-1"' });
      res.end();
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      serverPort = typeof addr === 'object' && addr ? addr.port : 0;
      resolve();
    });
  });
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe('Civitai streaming multipart uploader', () => {
  it('unwraps nested fetch err.cause codes instead of returning generic "fetch failed"', () => {
    const cause = Object.assign(new Error('Headers Timeout Error'), {
      code: 'UND_ERR_HEADERS_TIMEOUT',
    });
    const wrapped = new TypeError('fetch failed', { cause });
    const formatted = formatNetworkError(wrapped, 'fallback');
    assert.match(formatted, /Headers Timeout Error/);
    assert.match(formatted, /UND_ERR_HEADERS_TIMEOUT/);
  });

  it('infers chunk size accurately when /api/upload omits chunkSize', () => {
    const file224Mb = 224 * 1024 * 1024;
    assert.equal(resolveMultipartChunkSize(file224Mb, undefined, 3), 100 * 1024 * 1024);
    assert.equal(resolveMultipartChunkSize(file224Mb, undefined, 9), 25 * 1024 * 1024);
    assert.equal(resolveMultipartChunkSize(5_000_000, undefined, 1), 5_000_000);
    assert.equal(resolveMultipartChunkSize(file224Mb, 50 * 1024 * 1024, 5), 50 * 1024 * 1024);
  });

  it('streams a byte slice via Node HTTP, reports progress, and preserves exact bytes & Content-Length', async () => {
    serverMode = 'ok';
    const progressEvents: number[] = [];
    const offset = 300_000;
    const length = 700_000;

    const result = await putPartViaNodeStream({
      url: `http://127.0.0.1:${serverPort}/part-1`,
      filePath: sampleFilePath,
      offset,
      length,
      partNumber: 1,
      totalParts: 2,
      onPartBytesSent: (sent) => progressEvents.push(sent),
    });

    assert.equal(result.etag, '"stream-etag-1"');
    assert.equal(result.bytesSent, length);
    assert.equal(receivedHeaders['content-length'], String(length));
    assert.equal(receivedHeaders['content-type'], 'application/octet-stream');
    assert.ok(progressEvents.length >= 1);
    assert.equal(progressEvents[progressEvents.length - 1], length);

    const received = Buffer.concat(receivedChunks);
    assert.equal(received.length, length);
    assert.equal(received.equals(sampleBytes.subarray(offset, offset + length)), true);
  });

  it('surfaces S3/B2 XML error code and message on non-2xx responses', async () => {
    serverMode = 'xml_error';
    await assert.rejects(
      () =>
        putPartViaNodeStream({
          url: `http://127.0.0.1:${serverPort}/part-err`,
          filePath: sampleFilePath,
          offset: 0,
          length: 1024,
          partNumber: 1,
          totalParts: 1,
        }),
      /HTTP 403: SignatureDoesNotMatch: Request signature mismatch/
    );
  });

  it('fails fast on response timeout instead of hanging for 5 minutes', async () => {
    serverMode = 'hang_response';
    await assert.rejects(
      () =>
        putPartViaNodeStream({
          url: `http://127.0.0.1:${serverPort}/part-hang`,
          filePath: sampleFilePath,
          offset: 0,
          length: 1024,
          partNumber: 1,
          totalParts: 1,
          responseTimeoutMs: 150,
        }),
      /Timed out waiting for 127\.0\.0\.1 confirmation/
    );
  });

  it('retries failed part with forceIpv4=true on attempt 2 and reports status transitions', async () => {
    const attemptIpv4Flags: boolean[] = [];
    const statuses: string[] = [];

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url === 'https://civitai.com/api/upload') {
        return new Response(
          JSON.stringify({
            bucket: 'civitai-b2',
            key: 'model/1/weights.safetensors',
            uploadId: 'up-retry',
            backend: 'b2',
            urls: [
              {
                partNumber: 1,
                url: 'https://s3.us-west-004.backblazeb2.com/civitai-b2/model/1/weights.safetensors?partNumber=1&X-Amz-Signature=secret',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === 'https://civitai.com/api/upload/complete') {
        return new Response(
          JSON.stringify('https://s3.us-west-004.backblazeb2.com/civitai-b2/model/1/weights.safetensors'),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('{}', { status: 404 });
    };

    const client = new CivitaiTrpcClient('test-key', {
      fetchFn: mockFetch,
      putPartFn: async (opts) => {
        attemptIpv4Flags.push(Boolean(opts.forceIpv4));
        if (attemptIpv4Flags.length === 1) {
          throw new Error('Timed out connecting to s3.us-west-004.backblazeb2.com');
        }
        opts.onPartBytesSent?.(opts.length);
        return { etag: '"etag-ipv4"', bytesSent: opts.length };
      },
    });

    const res = await client.uploadModelFileMultipart({
      filePath: sampleFilePath,
      filename: 'weights.safetensors',
      fileSize: sampleBytes.length,
      onStatus: (d) => statuses.push(d),
    });

    assert.equal(res.url, 'https://s3.us-west-004.backblazeb2.com/civitai-b2/model/1/weights.safetensors');
    assert.deepEqual(attemptIpv4Flags, [false, true]);
    assert.ok(statuses.some((s) => /Requesting upload session/i.test(s)));
    assert.ok(statuses.some((s) => /Retrying weights\.safetensors.*attempt 2\/3/i.test(s)));
    assert.ok(statuses.some((s) => /Finalizing upload/i.test(s)));
  });
});
