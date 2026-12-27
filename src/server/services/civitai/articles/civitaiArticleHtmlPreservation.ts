const CIVITAI_IMAGE_CDN_BASE = 'https://image.civitai.com/xG1nkqKTMzGDvpLrqFT7WA';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\.[a-z0-9]{2,5})?$/i;

const ALLOWED_EMBED_IFRAME_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
  'player.vimeo.com',
  'strawpoll.com',
  'www.strawpoll.com',
  'civitai.com',
  'www.civitai.com',
  'instagram.com',
  'www.instagram.com',
]);

/** Converts a bare Civitai UUID or https URL into a safe displayable https:// image URL. */
export function resolveCivitaiDisplayImageUrl(raw: string | null | undefined, width = 1024): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^https:\/\//i.test(s)) return s;
  if (/^http:\/\/image\.civitai\.com\//i.test(s)) return s.replace(/^http:/i, 'https:');
  if (UUID_PATTERN.test(s)) {
    return `${CIVITAI_IMAGE_CDN_BASE}/${encodeURIComponent(s)}/width=${width}`;
  }
  return null;
}

function isAllowedIframeTag(iframeTag: string): boolean {
  const srcMatch = iframeTag.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
  const src = (srcMatch?.[1] || srcMatch?.[2] || srcMatch?.[3] || '').trim();
  if (!src) return false;
  try {
    const parsed = new URL(src);
    return parsed.protocol === 'https:' && ALLOWED_EMBED_IFRAME_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * Strips dangerous HTML tags, event handlers, and javascript:/vbscript:/data: URLs
 * while optionally preserving allowlisted third-party embed iframes inside Civitai widgets.
 */
export function sanitizeArticleHtml(
  raw: string | null | undefined,
  opts?: { allowTrustedEmbedIframes?: boolean }
): string {
  if (!raw || !raw.trim()) return '';
  let cleaned = raw
    .replace(/<(script|object|embed|style|form|svg|math|base|meta)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|object|embed|style|form|svg|math|base|meta)\b[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(
      /href\s*=\s*(?:(["'])\s*(?:javascript|vbscript|data):[^"']*\1|(?:javascript|vbscript|data):[^\s>]+)/gi,
      'href="#"'
    )
    .replace(
      /src\s*=\s*(?:(["'])\s*(?:javascript|vbscript|data):[^"']*\1|(?:javascript|vbscript|data):[^\s>]+)/gi,
      'src=""'
    );

  // Strip all iframes unless explicitly preserving allowlisted embeds
  cleaned = cleaned.replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>|<iframe\b[^>]*\/?>/gi, (match) => {
    if (opts?.allowTrustedEmbedIframes && isAllowedIframeTag(match)) {
      return match;
    }
    return '';
  });

  return cleaned.trim();
}

function escapeAttr(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function decodeAttr(val: string): string {
  return val
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

/** Extracts safe https:// image preview URLs from any Civitai HTML block or media tag. */
export function extractPreviewImageUrls(htmlFragment: string): string[] {
  const urls: string[] = [];
  const seen = new Set<string>();
  const attrPattern =
    /\b(?:src|data-src|url|data-url|uuid|data-uuid|image|data-image)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

  let match: RegExpExecArray | null;
  while ((match = attrPattern.exec(htmlFragment)) !== null) {
    const rawVal = (match[1] || match[2] || '').trim();
    if (!rawVal) continue;
    // Skip non-image embed page URLs (e.g. YouTube/StrawPoll/Civitai model links)
    if (
      /^https?:\/\//i.test(rawVal) &&
      !/(?:image\.civitai\.com|images\.civitai\.com|\.(?:png|jpe?g|webp|gif|avif)(?:[?#]|$))/i.test(rawVal)
    ) {
      continue;
    }
    const displayUrl = resolveCivitaiDisplayImageUrl(rawVal);
    if (displayUrl && !seen.has(displayUrl)) {
      seen.add(displayUrl);
      urls.push(displayUrl);
      if (urls.length >= 12) break;
    }
  }
  return urls;
}

function describePreservedBlock(
  tagName: string,
  attrs: string,
  previewUrls: string[]
): { label: string; kind: 'media' | 'embed' | 'table' | 'widget' } {
  const lower = `${tagName} ${attrs}`.toLowerCase();
  if (tagName === 'table') return { label: 'Table', kind: 'table' };
  if (lower.includes('youtube')) return { label: 'YouTube Embed', kind: 'embed' };
  if (lower.includes('instagram')) return { label: 'Instagram Embed', kind: 'embed' };
  if (lower.includes('strawpoll')) return { label: 'StrawPoll Widget', kind: 'embed' };
  if (lower.includes('vimeo')) return { label: 'Vimeo Embed', kind: 'embed' };
  if (tagName === 'video' || lower.includes('type="video"')) return { label: 'Civitai Video', kind: 'media' };
  if (lower.includes('carousel')) {
    return {
      label: previewUrls.length > 0 ? `Civitai Carousel (${previewUrls.length})` : 'Civitai Carousel',
      kind: 'media',
    };
  }
  if (previewUrls.length > 1) return { label: `Civitai Images (${previewUrls.length})`, kind: 'media' };
  if (previewUrls.length === 1 || tagName === 'figure' || tagName === 'edge-media' || lower.includes('media')) {
    return { label: 'Civitai Image', kind: 'media' };
  }
  if (lower.includes('model') || lower.includes('resource')) return { label: 'Civitai Model Embed', kind: 'widget' };
  if (tagName === 'iframe') return { label: 'Embedded Widget', kind: 'embed' };
  return { label: 'Civitai Widget', kind: 'widget' };
}

function shouldPreserveElement(tagName: string, attrs: string, innerHtml: string): boolean {
  if (tagName === 'figure' || tagName === 'edge-media' || tagName === 'video' || tagName === 'table' || tagName === 'iframe') {
    return true;
  }
  if (tagName === 'div') {
    // Preserve custom Civitai TipTap divs (media, embeds, carousels, model cards, or divs wrapping images/figures)
    if (/\b(?:data-[a-z0-9-]+|url|src|uuid)\s*=/i.test(attrs)) return true;
    if (/<(?:img|figure|video|iframe|edge-media)\b/i.test(innerHtml)) return true;
  }
  return false;
}

/** Finds the matching closing tag index for a balanced HTML element starting at `openEnd`. */
function findBalancedElementEnd(html: string, tagName: string, openEnd: number): number {
  const tagRegex = new RegExp(`<(\\/?)(${tagName})\\b[^>]*>`, 'gi');
  tagRegex.lastIndex = openEnd;
  let depth = 1;
  let match: RegExpExecArray | null;
  while ((match = tagRegex.exec(html)) !== null) {
    const full = match[0];
    const isClose = match[1] === '/';
    const isSelfClose = !isClose && /\/\s*>$/.test(full);
    if (isSelfClose) continue;
    depth += isClose ? -1 : 1;
    if (depth === 0) {
      return tagRegex.lastIndex;
    }
  }
  return -1;
}

export interface PreparedArticleEditorContent {
  editorHtml: string;
  preservedBlocks: Record<string, string>;
  preservedBlockCount: number;
}

/**
 * Analyzes sanitized Civitai article HTML and wraps custom Civitai media/widget/table blocks
 * into safe atomic placeholder nodes so TipTap can display image previews and round-trip
 * the exact original Civitai markup without data loss.
 */
export function prepareArticleHtmlForEditor(rawHtml: string | null | undefined): PreparedArticleEditorContent {
  const sanitized = sanitizeArticleHtml(rawHtml, { allowTrustedEmbedIframes: true });
  if (!sanitized) {
    return { editorHtml: '', preservedBlocks: {}, preservedBlockCount: 0 };
  }

  const preservedBlocks: Record<string, string> = {};
  let blockCounter = 0;
  let result = '';
  let cursor = 0;

  const candidateOpenTag = /<(div|figure|edge-media|video|table|iframe)\b([^>]*)>/gi;

  while (cursor < sanitized.length) {
    candidateOpenTag.lastIndex = cursor;
    const match = candidateOpenTag.exec(sanitized);
    if (!match) {
      result += sanitized.slice(cursor);
      break;
    }

    const startIdx = match.index;
    const openTagFull = match[0];
    const tagName = match[1].toLowerCase();
    const attrs = match[2] || '';
    const isSelfClosing = /\/\s*>$/.test(openTagFull);
    const openEnd = candidateOpenTag.lastIndex;

    const endIdx = isSelfClosing ? openEnd : findBalancedElementEnd(sanitized, tagName, openEnd);
    if (endIdx === -1) {
      // Unclosed tag; copy opening tag as-is and advance past it
      result += sanitized.slice(cursor, openEnd);
      cursor = openEnd;
      continue;
    }

    const fullElement = sanitized.slice(startIdx, endIdx);
    const innerHtml = isSelfClosing ? '' : sanitized.slice(openEnd, endIdx - `</${tagName}>`.length);

    if (!shouldPreserveElement(tagName, attrs, innerHtml)) {
      // Not a custom widget/media wrapper; keep scanning inside it
      result += sanitized.slice(cursor, openEnd);
      cursor = openEnd;
      continue;
    }

    blockCounter += 1;
    const blockId = `blk_${blockCounter}`;
    preservedBlocks[blockId] = fullElement;

    const previewUrls = extractPreviewImageUrls(fullElement);
    const { label, kind } = describePreservedBlock(tagName, attrs, previewUrls);

    result += sanitized.slice(cursor, startIdx);
    result += `<div data-civitai-preserved-block="1" data-block-id="${escapeAttr(blockId)}" data-block-label="${escapeAttr(label)}" data-block-kind="${escapeAttr(kind)}" data-preview-urls="${escapeAttr(JSON.stringify(previewUrls))}"></div>`;
    cursor = endIdx;
  }

  return {
    editorHtml: result.trim(),
    preservedBlocks,
    preservedBlockCount: blockCounter,
  };
}

/**
 * Restores preserved Civitai block placeholder tokens back into their exact sanitized
 * original HTML before saving to Civitai via `article.upsert`.
 */
export function restorePreservedBlocks(
  editorHtml: string | null | undefined,
  preservedBlocks?: Record<string, string> | null
): string {
  const sanitizedEditor = sanitizeArticleHtml(editorHtml, { allowTrustedEmbedIframes: false });
  if (!sanitizedEditor) return '';
  if (!preservedBlocks || Object.keys(preservedBlocks).length === 0) {
    return sanitizedEditor;
  }

  return sanitizedEditor
    .replace(/<div\b([^>]*data-civitai-preserved-block\s*=\s*(?:"1"|'1'|1)[^>]*)><\/div>/gi, (_full, attrs: string) => {
      const idMatch = attrs.match(/\bdata-block-id\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      const blockId = decodeAttr((idMatch?.[1] || idMatch?.[2] || '').trim());
      if (!blockId || !Object.prototype.hasOwnProperty.call(preservedBlocks, blockId)) {
        return '';
      }
      // Always re-sanitize restored HTML on the server (never trust client-supplied map blindly)
      return sanitizeArticleHtml(preservedBlocks[blockId], { allowTrustedEmbedIframes: true });
    })
    .trim();
}
