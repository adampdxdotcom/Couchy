import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import sharp from 'sharp';
import type * as OrtModule from 'onnxruntime-node';
import { appConfig } from '../../config.ts';
import {
  getBoolSetting,
  getNumberSetting,
  getSetting,
  getSettingsMap,
} from '../settingsService.ts';
import { getErrorMessage } from '../../../shared/errorUtils.ts';

const HF_MODEL_URL =
  'https://huggingface.co/SmilingWolf/wd-vit-tagger-v3/resolve/main/model.onnx';
const HF_TAGS_URL =
  'https://huggingface.co/SmilingWolf/wd-vit-tagger-v3/resolve/main/selected_tags.csv';

const INPUT_SIZE = 448;

export interface TagDefinition {
  name: string;
  category: number;
}

// Runtime state for lazy model download and ONNX session management
let isDownloading = false;
let downloadedBytes = 0;
let totalDownloadBytes = 0;
let downloadError: string | null = null;
let activeProvider = 'cpu';

let ortModulePromise: Promise<typeof OrtModule> | null = null;
let ortSession: OrtModule.InferenceSession | null = null;
let loadedSessionDevice: 'cpu' | 'gpu' | null = null;
let tagDefinitions: TagDefinition[] | null = null;

/** Lazily loads onnxruntime-node only when WD14 tagging inference actually runs. */
function getOrt(): Promise<typeof OrtModule> {
  if (!ortModulePromise) {
    ortModulePromise = import('onnxruntime-node');
  }
  return ortModulePromise;
}

/**
 * Resolves the directory inside data/local_models where the WD14 ONNX files live.
 */
export function getTaggerModelDir(): string {
  const dir = path.join(appConfig.localModelsDir, 'wd-vit-tagger-v3');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getModelOnnxPath(): string {
  return path.join(getTaggerModelDir(), 'model.onnx');
}

function getTagsCsvPath(): string {
  return path.join(getTaggerModelDir(), 'selected_tags.csv');
}

/**
 * Checks whether both model.onnx and selected_tags.csv are present on disk.
 */
export function isTaggerModelDownloaded(): boolean {
  try {
    const onnxStat = fs.statSync(getModelOnnxPath());
    const csvStat = fs.statSync(getTagsCsvPath());
    return onnxStat.size > 10_000_000 && csvStat.size > 10_000;
  } catch {
    return false;
  }
}

/**
 * Reads visual tagger settings from `app_settings` in one query.
 */
export function getTaggerSettings(): {
  enabled: boolean;
  threshold: number;
  device: 'cpu' | 'gpu';
} {
  const map = getSettingsMap([
    'visual_tagger_enabled',
    'visual_tagger_threshold',
    'visual_tagger_device',
  ]);
  const enabled = getBoolSetting('visual_tagger_enabled', false, map);
  const rawThreshold = getNumberSetting('visual_tagger_threshold', 0.35, map);
  const threshold = Math.max(0.1, Math.min(0.95, rawThreshold));
  const device = getSetting('visual_tagger_device', 'cpu', map) === 'gpu' ? 'gpu' : 'cpu';

  return { enabled, threshold, device };
}

/** Resets cached ONNX session so the next inference picks up a changed device preference. */
export function resetOrtSession(): void {
  ortSession = null;
}

/** Returns current model download progress and active ONNX execution provider state. */
export function getTaggerRuntimeSnapshot(): {
  activeProvider: string;
  isDownloading: boolean;
  downloadedBytes: number;
  totalDownloadBytes: number;
  downloadError: string | null;
} {
  return {
    activeProvider,
    isDownloading,
    downloadedBytes,
    totalDownloadBytes,
    downloadError,
  };
}

/**
 * Streams a remote file to disk atomically using a .part temporary file.
 */
async function downloadFileWithProgress(
  url: string,
  destPath: string,
  onBytes: (chunkBytes: number, contentLength: number) => void
): Promise<void> {
  const partPath = `${destPath}.part`;
  const headers: Record<string, string> = {};
  if (appConfig.hfApiToken) {
    headers.Authorization = `Bearer ${appConfig.hfApiToken}`;
  }

  const res = await fetch(url, { headers, redirect: 'follow' });
  if (!res.ok || !res.body) {
    throw new Error(`Failed to download ${path.basename(destPath)} (HTTP ${res.status})`);
  }

  const contentLength = Number(res.headers.get('content-length') || 0);
  const fileStream = fs.createWriteStream(partPath);
  const nodeStream = Readable.fromWeb(res.body as any);

  await new Promise<void>((resolve, reject) => {
    nodeStream.on('data', (chunk: Buffer) => {
      onBytes(chunk.length, contentLength);
    });
    nodeStream.on('error', (err) => {
      fileStream.destroy();
      reject(err);
    });
    fileStream.on('error', reject);
    fileStream.on('finish', resolve);
    nodeStream.pipe(fileStream);
  });

  fs.renameSync(partPath, destPath);
}

/**
 * Downloads selected_tags.csv and model.onnx into data/local_models/wd-vit-tagger-v3/ if not present.
 */
export async function ensureTaggerModelDownloaded(): Promise<boolean> {
  if (isTaggerModelDownloaded()) return true;
  if (isDownloading) return false;

  isDownloading = true;
  downloadedBytes = 0;
  totalDownloadBytes = 365_000_000; // Approx 365 MB until headers arrive
  downloadError = null;

  try {
    const csvPath = getTagsCsvPath();
    const onnxPath = getModelOnnxPath();

    // 1. Download selected_tags.csv first (~300 KB)
    if (!fs.existsSync(csvPath) || fs.statSync(csvPath).size < 10_000) {
      await downloadFileWithProgress(HF_TAGS_URL, csvPath, (chunk) => {
        downloadedBytes += chunk;
      });
    }

    // 2. Download model.onnx (~360 MB)
    if (!fs.existsSync(onnxPath) || fs.statSync(onnxPath).size < 10_000_000) {
      let onnxExpectedSet = false;
      await downloadFileWithProgress(HF_MODEL_URL, onnxPath, (chunk, total) => {
        if (!onnxExpectedSet && total > 0) {
          totalDownloadBytes = downloadedBytes + total;
          onnxExpectedSet = true;
        }
        downloadedBytes += chunk;
      });
    }

    tagDefinitions = null;
    ortSession = null;
    return true;
  } catch (err: unknown) {
    downloadError = getErrorMessage(err, 'Failed to download WD14 tagger model');
    return false;
  } finally {
    isDownloading = false;
  }
}

/**
 * Parses selected_tags.csv and caches the ordered tag list matching model output logits.
 */
export function loadTagDefinitions(): TagDefinition[] {
  if (tagDefinitions) return tagDefinitions;

  const raw = fs.readFileSync(getTagsCsvPath(), 'utf-8');
  const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
  // Skip CSV header: tag_id,name,category,count
  const parsed: TagDefinition[] = [];
  for (let i = 1; i < lines.length; i++) {
    const parts = lines[i].split(',');
    if (parts.length >= 3) {
      const rawName = parts[1].trim().replace(/_/g, ' ');
      const category = parseInt(parts[2].trim(), 10) || 0;
      parsed.push({ name: rawName, category });
    }
  }
  tagDefinitions = parsed;
  return parsed;
}

/**
 * Initializes or returns the cached ONNX Runtime session.
 * Attempts CUDA execution provider first when device === 'gpu', falling back cleanly to CPU.
 */
export async function getOrCreateSession(
  device: 'cpu' | 'gpu'
): Promise<OrtModule.InferenceSession> {
  if (ortSession && loadedSessionDevice === device) {
    return ortSession;
  }

  const ort = await getOrt();
  const modelPath = getModelOnnxPath();
  if (device === 'gpu') {
    try {
      ortSession = await ort.InferenceSession.create(modelPath, {
        executionProviders: ['cuda', 'cpu'],
      });
      loadedSessionDevice = 'gpu';
      activeProvider = 'cuda (with cpu fallback)';
      return ortSession;
    } catch {
      // Fallback to CPU if CUDA provider is unavailable in container
    }
  }

  ortSession = await ort.InferenceSession.create(modelPath, {
    executionProviders: ['cpu'],
  });
  loadedSessionDevice = device;
  activeProvider = 'cpu';
  return ortSession;
}

/**
 * Preprocesses an image file path or Buffer into a [1, 448, 448, 3] Float32 BGR tensor expected by WD14 v3.
 */
export async function preprocessImageToTensor(
  imageInput: string | Buffer
): Promise<OrtModule.Tensor> {
  const { data } = await sharp(imageInput)
    .flatten({ background: { r: 255, g: 255, b: 255 } })
    .resize(INPUT_SIZE, INPUT_SIZE, {
      fit: 'contain',
      background: { r: 255, g: 255, b: 255 },
    })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const floatData = new Float32Array(INPUT_SIZE * INPUT_SIZE * 3);
  const pixelCount = INPUT_SIZE * INPUT_SIZE;

  // Convert RGB uint8 to BGR float32 [0..255]
  for (let i = 0; i < pixelCount; i++) {
    const offset = i * 3;
    const r = data[offset];
    const g = data[offset + 1];
    const b = data[offset + 2];
    floatData[offset] = b;
    floatData[offset + 1] = g;
    floatData[offset + 2] = r;
  }

  const ort = await getOrt();
  return new ort.Tensor('float32', floatData, [1, INPUT_SIZE, INPUT_SIZE, 3]);
}

/**
 * Runs WD14 ONNX inference on an image Buffer or disk path, ensuring model weights are downloaded.
 */
export async function runWd14RawInference(imageInput: string | Buffer): Promise<{
  probs: Float32Array;
  tagsList: TagDefinition[];
}> {
  if (!isTaggerModelDownloaded()) {
    const ok = await ensureTaggerModelDownloaded();
    if (!ok) {
      throw new Error(downloadError || 'Failed to download local WD14 ONNX tagger model.');
    }
  }

  const settings = getTaggerSettings();
  const session = await getOrCreateSession(settings.device);
  const tagsList = loadTagDefinitions();
  const inputTensor = await preprocessImageToTensor(imageInput);

  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];
  const results = await session.run({ [inputName]: inputTensor });
  return {
    probs: results[outputName].data as Float32Array,
    tagsList,
  };
}
