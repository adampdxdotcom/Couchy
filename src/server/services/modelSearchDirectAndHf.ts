import path from 'path';
import { appConfig } from '../config.ts';
import { DOWNLOAD_WEIGHT_EXTS, inferSubfolderAndTypeFromPath } from './modelDownloadPaths.ts';
import {
  listHuggingFaceRepoFiles,
  parseHuggingFaceRepoAndFile,
} from './huggingFaceMetadataService.ts';
import { resolveCivitaiModelUrl } from './civitai/core/civitaiHttpAndParse.ts';
import { annotateInstalledSearchResults } from './civitai/models/civitaiModelEnrichmentService.ts';
import { classifyLoraFromMetadata } from './loraClassifierService.ts';
import type {
  ExternalModelFileOption,
  ExternalModelSearchResult,
  LoraCategory,
} from '../../shared/types.ts';

/**
 * Searches Hugging Face Hub API for model weight repositories (.safetensors, .gguf, .ckpt, .pth, etc.).
 */
export async function searchHuggingFaceModels(
  query: string,
  typeFilter?: string
): Promise<ExternalModelSearchResult[]> {
  const trimmed = query.trim();

  // If query is an exact owner/repo or Hugging Face URL, resolve it directly first
  const directRepo = parseHuggingFaceRepoAndFile(trimmed);
  if (directRepo && /^https?:\/\//i.test(trimmed)) {
    const resolved = await resolveDirectModelUrl(trimmed);
    return [resolved];
  }

  const headers: Record<string, string> = {};
  if (appConfig.hfApiToken) {
    headers.Authorization = `Bearer ${appConfig.hfApiToken}`;
  }

  const results: ExternalModelSearchResult[] = [];
  const seenRepos = new Set<string>();

  if (directRepo) {
    try {
      const resolved = await resolveDirectModelUrl(directRepo.repoId);
      results.push(resolved);
      seenRepos.add(resolved.id.toLowerCase());
    } catch {
      // continue to search query
    }
  }

  const typeHint =
    typeFilter === 'clip'
      ? 'text_encoders clip safetensors'
      : typeFilter === 'diffusion'
      ? 'gguf diffusion safetensors'
      : typeFilter
      ? `${typeFilter} safetensors`
      : 'safetensors comfyui';

  const searchTerm = trimmed
    ? typeFilter === 'clip' && !/clip|t5|encoder/i.test(trimmed)
      ? `${trimmed} clip`
      : trimmed
    : typeHint;

  const url = new URL('https://huggingface.co/api/models');
  url.searchParams.set('search', searchTerm);
  url.searchParams.set('limit', '10');
  url.searchParams.set('full', 'true');

  const res = await fetch(url.toString(), { headers });
  if (!res.ok) {
    throw new Error(`Hugging Face API returned HTTP ${res.status}`);
  }
  const items = (await res.json()) as any[];

  for (const repo of items || []) {
    const repoId = String(repo.id || '');
    if (!repoId || seenRepos.has(repoId.toLowerCase())) continue;

    const tags: string[] = Array.isArray(repo.tags) ? repo.tags : [];
    const siblings = Array.isArray(repo.siblings) ? repo.siblings : [];
    const availableFiles: ExternalModelFileOption[] = [];

    for (const s of siblings) {
      const rfilename = String(s.rfilename || '');
      const ext = path.extname(rfilename).toLowerCase();
      if (!DOWNLOAD_WEIGHT_EXTS.has(ext)) continue;

      const inferred = inferSubfolderAndTypeFromPath(rfilename, tags);
      const encodedPath = rfilename
        .split('/')
        .map((seg) => encodeURIComponent(seg))
        .join('/');

      availableFiles.push({
        rfilename,
        filename: path.basename(rfilename),
        fileSize: typeof s.size === 'number' ? s.size : s.lfs?.size ?? null,
        sha256Hash: s.lfs?.oid ? String(s.lfs.oid).toUpperCase() : null,
        downloadUrl: `https://huggingface.co/${repoId}/resolve/main/${encodedPath}`,
        modelType: inferred.modelType,
        suggestedSubfolder: inferred.suggestedSubfolder,
      });
    }

    if (availableFiles.length === 0) continue;

    const matchingFile = typeFilter
      ? availableFiles.find(
          (f) =>
            f.modelType === typeFilter ||
            (typeFilter === 'checkpoint' && f.modelType === 'diffusion') ||
            (typeFilter === 'diffusion' && f.modelType === 'checkpoint')
        )
      : availableFiles.find(
          (f) =>
            f.modelType === 'diffusion' ||
            f.modelType === 'checkpoint' ||
            f.modelType === 'lora'
        ) || availableFiles[0];

    if (typeFilter && !matchingFile) continue;
    const primary = matchingFile || availableFiles[0];

    const suggestedLoraCategory: LoraCategory | null =
      primary.modelType === 'lora'
        ? classifyLoraFromMetadata({
            name: repoId,
            filename: primary.filename,
            tags,
          })
        : null;

    results.push({
      provider: 'huggingface',
      id: repoId,
      hfRepoId: repoId,
      name: repoId,
      modelType: primary.modelType,
      suggestedSubfolder: primary.suggestedSubfolder,
      suggestedLoraCategory,
      versionName: 'main',
      filename: primary.filename,
      fileSize: primary.fileSize,
      sha256Hash: primary.sha256Hash,
      downloadUrl: primary.downloadUrl,
      creator: repoId.split('/')[0] || 'HuggingFace',
      description: `Hugging Face repository ${repoId} (${repo.downloads || 0} downloads · ${
        availableFiles.length
      } weight file${availableFiles.length === 1 ? '' : 's'})`,
      availableFiles,
      totalRepoFilesCount: availableFiles.length,
    });
  }

  return annotateInstalledSearchResults(results);
}

/**
 * Resolves a pasted Civitai URL (.com or .red), Hugging Face URL/repo, or direct weight link into an ExternalModelSearchResult.
 */
export async function resolveDirectModelUrl(rawInput: string): Promise<ExternalModelSearchResult> {
  const input = rawInput.trim();
  if (!input) {
    throw new Error('Please paste a URL or Hugging Face repository ID.');
  }

  // 1. Hugging Face URL or owner/repo
  const hfParsed = parseHuggingFaceRepoAndFile(input);
  if (hfParsed) {
    const repoData = await listHuggingFaceRepoFiles(hfParsed.repoId, hfParsed.branch);
    if (repoData.files.length === 0) {
      throw new Error(`No supported model weight files found in Hugging Face repo ${hfParsed.repoId}.`);
    }

    const matchedFile =
      (hfParsed.filePath
        ? repoData.files.find(
            (f) =>
              f.rfilename.toLowerCase() === hfParsed.filePath!.toLowerCase() ||
              f.filename.toLowerCase() === path.basename(hfParsed.filePath!).toLowerCase()
          )
        : null) || repoData.files[0];

    const suggestedLoraCategory: LoraCategory | null =
      matchedFile.modelType === 'lora'
        ? classifyLoraFromMetadata({
            name: repoData.repoId,
            filename: matchedFile.filename,
            tags: repoData.tags,
          })
        : null;

    return annotateInstalledSearchResults([
      {
        provider: 'huggingface',
        id: repoData.repoId,
        hfRepoId: repoData.repoId,
        name: repoData.repoId,
        modelType: matchedFile.modelType,
        suggestedSubfolder: matchedFile.suggestedSubfolder,
        suggestedLoraCategory,
        versionName: hfParsed.branch,
        filename: matchedFile.filename,
        fileSize: matchedFile.fileSize,
        sha256Hash: matchedFile.sha256Hash,
        downloadUrl: matchedFile.downloadUrl,
        creator: repoData.repoId.split('/')[0] || 'HuggingFace',
        description: `Hugging Face repository ${repoData.repoId} (${repoData.files.length} weight file${
          repoData.files.length === 1 ? '' : 's'
        })`,
        availableFiles: repoData.files,
        totalRepoFilesCount: repoData.files.length,
      },
    ])[0];
  }

  // 2. Civitai Model Page or API Download URL (.com or .red)
  if (/^https?:\/\/(www\.)?civitai\.(com|red)\//i.test(input)) {
    const result = await resolveCivitaiModelUrl(input);
    return annotateInstalledSearchResults([result])[0];
  }

  // 3. Generic Direct File URL
  if (/^https?:\/\//i.test(input)) {
    const parsedUrl = new URL(input);
    const rawBasename =
      decodeURIComponent(path.basename(parsedUrl.pathname)) || 'downloaded_model.safetensors';
    const cleanFilename = DOWNLOAD_WEIGHT_EXTS.has(path.extname(rawBasename).toLowerCase())
      ? rawBasename
      : `${rawBasename}.safetensors`;
    const inferred = inferSubfolderAndTypeFromPath(parsedUrl.pathname);

    const suggestedLoraCategory: LoraCategory | null =
      inferred.modelType === 'lora'
        ? classifyLoraFromMetadata({
            name: cleanFilename,
            filename: cleanFilename,
          })
        : null;

    return annotateInstalledSearchResults([
      {
        provider: 'direct',
        id: cleanFilename,
        name: cleanFilename.replace(/\.(safetensors|gguf|ckpt|pt|pth|bin|sft)$/i, ''),
        modelType: inferred.modelType,
        suggestedSubfolder: inferred.suggestedSubfolder,
        suggestedLoraCategory,
        versionName: 'Direct URL',
        filename: cleanFilename,
        fileSize: null,
        sha256Hash: null,
        downloadUrl: input,
        creator: parsedUrl.hostname,
        description: `Direct download from ${parsedUrl.hostname}`,
        availableFiles: [
          {
            rfilename: cleanFilename,
            filename: cleanFilename,
            fileSize: null,
            sha256Hash: null,
            downloadUrl: input,
            modelType: inferred.modelType,
            suggestedSubfolder: inferred.suggestedSubfolder,
          },
        ],
        totalRepoFilesCount: 1,
      },
    ])[0];
  }

  throw new Error(
    'Unrecognized URL or repository format. Paste a Civitai URL, Hugging Face URL/repo (owner/repo), or direct model file link.'
  );
}
