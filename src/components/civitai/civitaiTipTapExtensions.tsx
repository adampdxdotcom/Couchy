import React, { useState } from 'react';
import { Node, mergeAttributes } from '@tiptap/core';
import Image from '@tiptap/extension-image';
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  type NodeViewProps,
} from '@tiptap/react';
import { Image as ImageIcon, Lock, Table as TableIcon, Video } from 'lucide-react';

const CIVITAI_IMAGE_CDN_BASE = 'https://image.civitai.com/xG1nkqKTMzGDvpLrqFT7WA';
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\.[a-z0-9]{2,5})?$/i;

function resolveDisplaySrc(raw: string | null | undefined): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  if (/^https:\/\//i.test(s)) return s;
  if (/^http:\/\/image\.civitai\.com\//i.test(s)) return s.replace(/^http:/i, 'https:');
  if (UUID_PATTERN.test(s)) {
    return `${CIVITAI_IMAGE_CDN_BASE}/${encodeURIComponent(s)}/width=1024`;
  }
  return null;
}

/** Visual node view for CivitaiImage that renders bare UUIDs via Civitai CDN while preserving exact original attributes. */
const CivitaiImageNodeView: React.FC<NodeViewProps> = ({ node, selected }) => {
  const [failed, setFailed] = useState(false);
  const rawSrc = String(node.attrs.src || '');
  const alt = String(node.attrs.alt || node.attrs.filename || 'Article image');
  const displayUrl = resolveDisplaySrc(rawSrc);

  return (
    <NodeViewWrapper
      as="div"
      className={`my-2.5 inline-block max-w-full rounded-lg overflow-hidden border transition-colors ${
        selected ? 'border-indigo-400 ring-2 ring-indigo-500/40' : 'border-zinc-800'
      }`}
    >
      {displayUrl && !failed ? (
        <img
          src={displayUrl}
          alt={alt}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
          className="block max-w-full max-h-[360px] h-auto bg-zinc-950"
        />
      ) : (
        <div className="px-3.5 py-3 bg-zinc-950 text-zinc-400 flex items-center gap-2 text-[11px]">
          <ImageIcon className="w-4 h-4 text-zinc-500 shrink-0" />
          <span className="truncate max-w-xs">{alt} (image preserved on save)</span>
        </div>
      )}
    </NodeViewWrapper>
  );
};

/**
 * Extended TipTap Image node that preserves Civitai's custom image attributes
 * (filename, width, height, data-type, data-id, class) and displays bare UUID sources.
 */
export const CivitaiImage = Image.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      src: {
        default: null,
        parseHTML: (el) =>
          el.getAttribute('src') ||
          el.getAttribute('data-src') ||
          el.getAttribute('url') ||
          el.getAttribute('data-url'),
      },
      filename: { default: null },
      width: { default: null },
      height: { default: null },
      'data-type': { default: null },
      'data-id': { default: null },
      class: { default: null },
    };
  },

  addNodeView() {
    return ReactNodeViewRenderer(CivitaiImageNodeView);
  },
});

function parsePreviewUrls(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((u): u is string => typeof u === 'string' && /^https:\/\//i.test(u));
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.filter((u): u is string => typeof u === 'string' && /^https:\/\//i.test(u));
      }
    } catch {
      // ignore invalid JSON
    }
  }
  return [];
}

/** Visual node view for preserved Civitai media/widget/table blocks (renders images visually without raw HTML injection). */
const CivitaiPreservedBlockView: React.FC<NodeViewProps> = ({ node, selected }) => {
  const [failedMap, setFailedMap] = useState<Record<number, boolean>>({});
  const label = String(node.attrs.blockLabel || 'Civitai Block');
  const kind = String(node.attrs.blockKind || 'widget');
  const previewUrls = parsePreviewUrls(node.attrs.previewUrls);

  const KindIcon = kind === 'table' ? TableIcon : kind === 'embed' ? Video : ImageIcon;

  return (
    <NodeViewWrapper
      as="div"
      contentEditable={false}
      className={`my-3 rounded-lg border bg-zinc-950/90 overflow-hidden select-none transition-colors ${
        selected ? 'border-indigo-400 ring-2 ring-indigo-500/35' : 'border-zinc-800'
      }`}
    >
      {/* Visual preview of preserved Civitai image(s) when available */}
      {previewUrls.length > 0 && (
        <div
          className={`p-2 bg-zinc-950 ${
            previewUrls.length > 1 ? 'grid grid-cols-2 sm:grid-cols-3 gap-2' : ''
          }`}
        >
          {previewUrls.map((url, idx) =>
            !failedMap[idx] ? (
              <img
                key={`${url}-${idx}`}
                src={url}
                alt={`${label} preview ${idx + 1}`}
                referrerPolicy="no-referrer"
                onError={() => setFailedMap((prev) => ({ ...prev, [idx]: true }))}
                className={
                  previewUrls.length > 1
                    ? 'w-full h-36 object-cover rounded-md border border-zinc-800/80 bg-zinc-900'
                    : 'block max-w-full max-h-[360px] h-auto rounded-md border border-zinc-800/80 bg-zinc-900'
                }
              />
            ) : (
              <div
                key={`${url}-${idx}`}
                className="px-3 py-4 rounded-md border border-zinc-800 bg-zinc-900 text-[11px] text-zinc-400 flex items-center gap-2"
              >
                <ImageIcon className="w-4 h-4 text-zinc-500 shrink-0" />
                <span>Civitai image preview unavailable (markup preserved on save)</span>
              </div>
            )
          )}
        </div>
      )}

      {/* Subtle footer bar identifying the preserved Civitai block */}
      <div className="px-3 py-1.5 bg-zinc-900/80 border-t border-zinc-800/80 flex items-center justify-between gap-2 text-[11px] text-zinc-400">
        <div className="flex items-center gap-1.5 min-w-0">
          <KindIcon className="w-3.5 h-3.5 text-indigo-400 shrink-0" />
          <span className="font-medium text-zinc-200 truncate">{label}</span>
          <span aria-hidden="true" className="text-zinc-600">·</span>
          <span className="text-zinc-400 truncate">Preserved untouched on save</span>
        </div>
        <Lock className="w-3 h-3 text-zinc-500 shrink-0" />
      </div>
    </NodeViewWrapper>
  );
};

/**
 * Atomic TipTap block node representing a preserved Civitai media/widget/table block.
 * Serializes back to its placeholder marker so the backend restores exact original Civitai HTML.
 */
export const CivitaiPreservedBlock = Node.create({
  name: 'civitaiPreservedBlock',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      blockId: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-block-id') || '',
        renderHTML: (attrs) => ({ 'data-block-id': attrs.blockId }),
      },
      blockLabel: {
        default: 'Civitai Block',
        parseHTML: (el) => el.getAttribute('data-block-label') || 'Civitai Block',
        renderHTML: (attrs) => ({ 'data-block-label': attrs.blockLabel }),
      },
      blockKind: {
        default: 'widget',
        parseHTML: (el) => el.getAttribute('data-block-kind') || 'widget',
        renderHTML: (attrs) => ({ 'data-block-kind': attrs.blockKind }),
      },
      previewUrls: {
        default: '[]',
        parseHTML: (el) => el.getAttribute('data-preview-urls') || '[]',
        renderHTML: (attrs) => ({
          'data-preview-urls':
            typeof attrs.previewUrls === 'string'
              ? attrs.previewUrls
              : JSON.stringify(attrs.previewUrls || []),
        }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-civitai-preserved-block="1"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-civitai-preserved-block': '1' })];
  },

  addNodeView() {
    return ReactNodeViewRenderer(CivitaiPreservedBlockView);
  },
});
