import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { initTempDb, type TempDbContext } from './helpers/tempDb.ts';

let ctx: TempDbContext;
let tempDownloadsDir = '';
let tempComfyModelsDir = '';
const origFetch = globalThis.fetch;

let appConfig: typeof import('../src/server/config.ts').appConfig;
let buildAuthorizedDownloadHeaders: typeof import('../src/server/services/modelDownloadExecutor.ts').buildAuthorizedDownloadHeaders;
let executeDownloadJob: typeof import('../src/server/services/modelDownloadExecutor.ts').executeDownloadJob;
let startConfirmedModelDownload: typeof import('../src/server/services/modelDownloadConfirmationService.ts').startConfirmedModelDownload;

const origConfig = {
  downloadsDir: '',
  comfyuiModelsDir: '',
  civitaiApiKey: '',
  hfApiToken: '',
};

before(async () => {
  ctx = await initTempDb('couchy-download-auth-guard-test');
  tempDownloadsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'couchy-dl-auth-'));
  tempComfyModelsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'couchy-cm-auth-'));

  ({ appConfig } = await import('../src/server/config.ts'));
  origConfig.downloadsDir = appConfig.downloadsDir;
  origConfig.comfyuiModelsDir = appConfig.comfyuiModelsDir;
  origConfig.civitaiApiKey = appConfig.civitaiApiKey;
  origConfig.hfApiToken = appConfig.hfApiToken;

  appConfig.downloadsDir = tempDownloadsDir;
  appConfig.comfyuiModelsDir = tempComfyModelsDir;
  appConfig.civitaiApiKey = 'test-civitai-secret-token';
  appConfig.hfApiToken = 'test-hf-secret-token';

  ({ buildAuthorizedDownloadHeaders, executeDownloadJob } = await import(
    '../src/server/services/modelDownloadExecutor.ts'
  ));
  ({ startConfirmedModelDownload } = await import(
    '../src/server/services/modelDownloadConfirmationService.ts'
  ));
});

after(() => {
  globalThis.fetch = origFetch;
  if (appConfig) {
    appConfig.downloadsDir = origConfig.downloadsDir;
    appConfig.comfyuiModelsDir = origConfig.comfyuiModelsDir;
    appConfig.civitaiApiKey = origConfig.civitaiApiKey;
    appConfig.hfApiToken = origConfig.hfApiToken;
  }
  if (tempDownloadsDir) fs.rmSync(tempDownloadsDir, { recursive: true, force: true });
  if (tempComfyModelsDir) fs.rmSync(tempComfyModelsDir, { recursive: true, force: true });
  ctx?.cleanup();
});

describe('Model download auth header host guard & URL validation', () => {
  it('attaches Civitai Bearer token only for official HTTPS civitai.com and civitai.red hosts', () => {
    assert.deepEqual(
      buildAuthorizedDownloadHeaders('civitai', 'https://civitai.com/api/download/models/123'),
      { Authorization: 'Bearer test-civitai-secret-token' }
    );
    assert.deepEqual(
      buildAuthorizedDownloadHeaders('civitai', 'https://www.civitai.com/api/download/models/123'),
      { Authorization: 'Bearer test-civitai-secret-token' }
    );
    assert.deepEqual(
      buildAuthorizedDownloadHeaders('civitai', 'https://civitai.red/api/download/models/123'),
      { Authorization: 'Bearer test-civitai-secret-token' }
    );

    // Must never send Civitai token to lookalike hosts, third-party domains, or plaintext HTTP
    for (const badUrl of [
      'http://civitai.com/api/download/models/123',
      'https://evil-civitai.com/model.safetensors',
      'https://civitai.com.attacker.example/model.safetensors',
      'https://example.com/civitai.com/model.safetensors',
      'file:///etc/passwd',
      'not-a-url',
    ]) {
      assert.deepEqual(
        buildAuthorizedDownloadHeaders('civitai', badUrl),
        {},
        `Should omit Civitai auth header for ${badUrl}`
      );
    }

    // Direct provider never sends provider tokens even for Civitai URLs
    assert.deepEqual(
      buildAuthorizedDownloadHeaders('direct', 'https://civitai.com/api/download/models/123'),
      {}
    );
  });

  it('attaches Hugging Face Bearer token only for official HTTPS huggingface.co and hf.co hosts', () => {
    assert.deepEqual(
      buildAuthorizedDownloadHeaders(
        'huggingface',
        'https://huggingface.co/org/repo/resolve/main/model.safetensors'
      ),
      { Authorization: 'Bearer test-hf-secret-token' }
    );
    assert.deepEqual(
      buildAuthorizedDownloadHeaders(
        'huggingface',
        'https://hf.co/org/repo/resolve/main/model.safetensors'
      ),
      { Authorization: 'Bearer test-hf-secret-token' }
    );

    for (const badUrl of [
      'http://huggingface.co/org/repo/resolve/main/model.safetensors',
      'https://not-huggingface.co/model.safetensors',
      'https://huggingface.co.attacker.example/model.safetensors',
      'https://example.com/model.safetensors',
    ]) {
      assert.deepEqual(
        buildAuthorizedDownloadHeaders('huggingface', badUrl),
        {},
        `Should omit HF auth header for ${badUrl}`
      );
    }
  });

  it('rejects non-HTTP(S) download URLs before creating a download job', async () => {
    for (const badUrl of [
      'file:///etc/passwd',
      'ftp://example.com/model.safetensors',
      'javascript:alert(1)',
      '',
    ]) {
      await assert.rejects(
        () =>
          startConfirmedModelDownload({
            provider: 'direct',
            modelName: 'Bad URL Model',
            filename: 'bad.safetensors',
            modelType: 'lora',
            subfolder: 'loras',
            sourceUrl: badUrl,
          }),
        /HTTP|HTTPS|http:\/\/|https:\/\//i
      );
    }
  });

  it('omits Authorization header in executeDownloadJob when provider claims civitai for an untrusted host', async () => {
    const payload = Buffer.from('UNTRUSTED_HOST_MODEL_BYTES');
    const sha256 = crypto.createHash('sha256').update(payload).digest('hex').toUpperCase();
    let capturedHeaders: Record<string, string> | undefined;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const urlStr = String(input);
      if (urlStr === 'https://untrusted.example/fake.safetensors') {
        capturedHeaders = (init?.headers as Record<string, string>) || {};
        return new Response(payload, {
          status: 200,
          headers: { 'content-length': String(payload.length) },
        });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const destPath = path.join(tempDownloadsDir, 'loras', 'untrusted_host.safetensors');
    const info = ctx.db
      .prepare(
        `INSERT INTO download_jobs
          (provider, model_name, model_type, source_url, destination_path, expected_hash, status)
         VALUES ('civitai', 'Untrusted Host Test', 'lora', ?, ?, ?, 'downloading')`
      )
      .run('https://untrusted.example/fake.safetensors', destPath, sha256);

    await executeDownloadJob(Number(info.lastInsertRowid), {
      provider: 'civitai',
      modelName: 'Untrusted Host Test',
      safeFilename: 'untrusted_host.safetensors',
      effectiveModelType: 'lora',
      destinationPath: destPath,
      sourceUrl: 'https://untrusted.example/fake.safetensors',
      expectedHash: sha256,
      civitaiMeta: { previewImages: [] },
    });

    assert.ok(capturedHeaders !== undefined, 'Expected fetch to be invoked');
    assert.equal(
      capturedHeaders.Authorization,
      undefined,
      'Must not send CIVITAI_API_KEY to untrusted host'
    );
  });
});
