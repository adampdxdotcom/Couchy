import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import sharp from 'sharp';
import type * as OrtModule from 'onnxruntime-node';
import { appConfig } from '../config.ts';
import {
  applyFaceNms,
  l2Normalize,
  warpAlignedFace112,
  type DetectedFaceBox,
} from './faceAlignmentUtils.ts';

const DET_INPUT_SIZE = 640;
const REC_INPUT_SIZE = 112;

const MODEL_DOWNLOAD_MIRRORS: Record<'det_10g.onnx' | 'w600k_r50.onnx', string[]> = {
  'det_10g.onnx': [
    'https://huggingface.co/PcZerokey/insightface/resolve/main/buffalo_l/det_10g.onnx',
    'https://huggingface.co/LPDoctor/insightface/resolve/main/models/buffalo_l/det_10g.onnx',
  ],
  'w600k_r50.onnx': [
    'https://huggingface.co/PcZerokey/insightface/resolve/main/buffalo_l/w600k_r50.onnx',
    'https://huggingface.co/LPDoctor/insightface/resolve/main/models/buffalo_l/w600k_r50.onnx',
  ],
};

let ortModulePromise: Promise<typeof OrtModule> | null = null;
let detSession: OrtModule.InferenceSession | null = null;
let recSession: OrtModule.InferenceSession | null = null;
let ensureModelsPromise: Promise<void> | null = null;

/** Lazily loads onnxruntime-node only when face recognition actually runs. */
function getOrt(): Promise<typeof OrtModule> {
  if (!ortModulePromise) {
    ortModulePromise = import('onnxruntime-node');
  }
  return ortModulePromise;
}

function getFaceModelDir(): string {
  const dir = path.join(appConfig.localModelsDir, 'insightface-buffalo-l');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function getDetModelPath(): string {
  return path.join(getFaceModelDir(), 'det_10g.onnx');
}

function getRecModelPath(): string {
  return path.join(getFaceModelDir(), 'w600k_r50.onnx');
}

export function areFaceModelsDownloaded(): boolean {
  try {
    const detStat = fs.statSync(getDetModelPath());
    const recStat = fs.statSync(getRecModelPath());
    return detStat.size > 5_000_000 && recStat.size > 50_000_000;
  } catch {
    return false;
  }
}

async function downloadFileAtomic(urls: string[], destPath: string): Promise<void> {
  const partPath = `${destPath}.part`;
  let lastErr: unknown = null;

  for (const url of urls) {
    try {
      const headers: Record<string, string> = {};
      if (appConfig.hfApiToken) {
        headers.Authorization = `Bearer ${appConfig.hfApiToken}`;
      }
      const res = await fetch(url, { headers, redirect: 'follow' });
      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status} downloading ${path.basename(destPath)}`);
      }
      const fileStream = fs.createWriteStream(partPath);
      const nodeStream = Readable.fromWeb(res.body as any);
      await new Promise<void>((resolve, reject) => {
        nodeStream.on('error', (err) => {
          fileStream.destroy();
          reject(err);
        });
        fileStream.on('error', reject);
        fileStream.on('finish', resolve);
        nodeStream.pipe(fileStream);
      });
      fs.renameSync(partPath, destPath);
      return;
    } catch (err) {
      lastErr = err;
      try {
        if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
      } catch {
        // ignore cleanup error
      }
    }
  }

  throw lastErr instanceof Error
    ? lastErr
    : new Error(`Failed to download ${path.basename(destPath)}`);
}

/** Ensures both InsightFace ONNX models (`det_10g.onnx` and `w600k_r50.onnx`) are cached locally. */
export async function ensureFaceModelsReady(): Promise<void> {
  if (areFaceModelsDownloaded() && detSession && recSession) return;
  if (ensureModelsPromise) return ensureModelsPromise;

  ensureModelsPromise = (async () => {
    try {
      if (!fs.existsSync(getDetModelPath()) || fs.statSync(getDetModelPath()).size < 5_000_000) {
        await downloadFileAtomic(MODEL_DOWNLOAD_MIRRORS['det_10g.onnx'], getDetModelPath());
      }
      if (!fs.existsSync(getRecModelPath()) || fs.statSync(getRecModelPath()).size < 50_000_000) {
        await downloadFileAtomic(MODEL_DOWNLOAD_MIRRORS['w600k_r50.onnx'], getRecModelPath());
      }

      if (!detSession || !recSession) {
        const ort = await getOrt();
        if (!detSession) {
          detSession = await ort.InferenceSession.create(getDetModelPath(), {
            executionProviders: ['cpu'],
          });
        }
        if (!recSession) {
          recSession = await ort.InferenceSession.create(getRecModelPath(), {
            executionProviders: ['cpu'],
          });
        }
      }
    } finally {
      ensureModelsPromise = null;
    }
  })();

  return ensureModelsPromise;
}

/**
 * Decodes SCRFD (`det_10g.onnx`) multi-stride outputs dynamically by tensor dimensions
 * (matching row count per stride and column count 1=score, 4=bbox, 10=kps).
 */
function decodeScrfdOutputs(
  outputs: OrtModule.InferenceSession.OnnxValueMapType,
  scale: number,
  imgW: number,
  imgH: number,
  scoreThreshold = 0.45
): DetectedFaceBox[] {
  const strides = [8, 16, 32] as const;
  const numAnchors = 2;
  const tensorList = Object.values(outputs);
  const candidates: DetectedFaceBox[] = [];

  for (const stride of strides) {
    const gridSize = DET_INPUT_SIZE / stride;
    const expectedRows = gridSize * gridSize * numAnchors;

    const findByCols = (cols: number) =>
      tensorList.find((t) => {
        const dims = t.dims;
        if (dims.length === 2) return dims[0] === expectedRows && dims[1] === cols;
        if (dims.length === 3) return dims[1] === expectedRows && dims[2] === cols;
        return false;
      });

    const scoresTensor = findByCols(1);
    const bboxesTensor = findByCols(4);
    const kpsTensor = findByCols(10);
    if (!scoresTensor || !bboxesTensor || !kpsTensor) continue;

    const scores = scoresTensor.data as Float32Array;
    const bboxes = bboxesTensor.data as Float32Array;
    const kps = kpsTensor.data as Float32Array;

    let idx = 0;
    for (let row = 0; row < gridSize; row++) {
      for (let col = 0; col < gridSize; col++) {
        const cx = col * stride;
        const cy = row * stride;
        for (let a = 0; a < numAnchors; a++) {
          const score = scores[idx];
          if (score >= scoreThreshold) {
            const bOff = idx * 4;
            const x1 = Math.max(0, (cx - bboxes[bOff] * stride) / scale);
            const y1 = Math.max(0, (cy - bboxes[bOff + 1] * stride) / scale);
            const x2 = Math.min(imgW, (cx + bboxes[bOff + 2] * stride) / scale);
            const y2 = Math.min(imgH, (cy + bboxes[bOff + 3] * stride) / scale);

            const kOff = idx * 10;
            const landmarks: [number, number][] = [];
            for (let k = 0; k < 5; k++) {
              landmarks.push([
                (cx + kps[kOff + k * 2] * stride) / scale,
                (cy + kps[kOff + k * 2 + 1] * stride) / scale,
              ]);
            }

            if (x2 - x1 >= 12 && y2 - y1 >= 12) {
              candidates.push({ x1, y1, x2, y2, score, landmarks });
            }
          }
          idx++;
        }
      }
    }
  }

  return applyFaceNms(candidates, 0.4);
}

/**
 * Runs SCRFD face detection + 5-point ArcFace alignment + ResNet-50 embedding extraction
 * on an image file path or Buffer. Returns embeddings ordered by prominence (score * area).
 */
export async function extractFaceEmbeddings(
  imageInput: string | Buffer,
  maxFaces = 5
): Promise<Array<{ box: DetectedFaceBox; embedding: Float32Array }>> {
  await ensureFaceModelsReady();
  if (!detSession || !recSession) {
    throw new Error('Face recognition models could not be initialized.');
  }

  // Decode orientation-corrected source image to RGB buffer (cap large originals cleanly to ~1600px)
  const { data: rgbBuffer, info } = await sharp(imageInput)
    .rotate()
    .flatten({ background: { r: 0, g: 0, b: 0 } })
    .resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const srcW = info.width;
  const srcH = info.height;
  const scale = Math.min(DET_INPUT_SIZE / srcW, DET_INPUT_SIZE / srcH);
  const resizedW = Math.max(1, Math.round(srcW * scale));
  const resizedH = Math.max(1, Math.round(srcH * scale));

  // Build 640x640 top-left letterboxed RGB tensor for SCRFD
  const { data: detRgb } = await sharp(rgbBuffer, {
    raw: { width: srcW, height: srcH, channels: 3 },
  })
    .resize(resizedW, resizedH)
    .extend({
      top: 0,
      left: 0,
      bottom: Math.max(0, DET_INPUT_SIZE - resizedH),
      right: Math.max(0, DET_INPUT_SIZE - resizedW),
      background: { r: 0, g: 0, b: 0 },
    })
    .raw()
    .toBuffer({ resolveWithObject: true });

  const detPixels = DET_INPUT_SIZE * DET_INPUT_SIZE;
  const detTensorData = new Float32Array(3 * detPixels);
  for (let i = 0; i < detPixels; i++) {
    const p = i * 3;
    detTensorData[i] = (detRgb[p] - 127.5) / 128.0;
    detTensorData[detPixels + i] = (detRgb[p + 1] - 127.5) / 128.0;
    detTensorData[detPixels * 2 + i] = (detRgb[p + 2] - 127.5) / 128.0;
  }

  const ort = await getOrt();
  const detOutputs = await detSession.run({
    [detSession.inputNames[0]]: new ort.Tensor('float32', detTensorData, [
      1,
      3,
      DET_INPUT_SIZE,
      DET_INPUT_SIZE,
    ]),
  });

  const boxes = decodeScrfdOutputs(detOutputs, scale, srcW, srcH, 0.45);
  if (boxes.length === 0) return [];

  // Prioritize large, confident faces first
  boxes.sort((a, b) => {
    const scoreA = a.score * Math.sqrt((a.x2 - a.x1) * (a.y2 - a.y1));
    const scoreB = b.score * Math.sqrt((b.x2 - b.x1) * (b.y2 - b.y1));
    return scoreB - scoreA;
  });

  const results: Array<{ box: DetectedFaceBox; embedding: Float32Array }> = [];
  const recPixels = REC_INPUT_SIZE * REC_INPUT_SIZE;
  const recInputName = recSession.inputNames[0];
  const recOutputName = recSession.outputNames[0];

  for (const box of boxes.slice(0, maxFaces)) {
    const alignedRgb = warpAlignedFace112(rgbBuffer, srcW, srcH, box.landmarks);
    const recTensorData = new Float32Array(3 * recPixels);
    for (let i = 0; i < recPixels; i++) {
      const p = i * 3;
      recTensorData[i] = (alignedRgb[p] - 127.5) / 127.5;
      recTensorData[recPixels + i] = (alignedRgb[p + 1] - 127.5) / 127.5;
      recTensorData[recPixels * 2 + i] = (alignedRgb[p + 2] - 127.5) / 127.5;
    }

    const recOut = await recSession.run({
      [recInputName]: new ort.Tensor('float32', recTensorData, [
        1,
        3,
        REC_INPUT_SIZE,
        REC_INPUT_SIZE,
      ]),
    });

    const rawVec = recOut[recOutputName].data as Float32Array;
    results.push({ box, embedding: l2Normalize(rawVec) });
  }

  return results;
}
