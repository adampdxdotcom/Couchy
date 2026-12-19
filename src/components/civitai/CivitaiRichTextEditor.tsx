import React, { useEffect, useState } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { TextStyle } from '@tiptap/extension-text-style';
import { Color } from '@tiptap/extension-color';
import { TextAlign } from '@tiptap/extension-text-align';
import { Placeholder } from '@tiptap/extension-placeholder';
import { CivitaiImage, CivitaiPreservedBlock } from './civitaiTipTapExtensions.tsx';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Code,
  Code2,
  ImagePlus,
  Italic,
  Link2,
  Link2Off,
  List,
  ListOrdered,
  Loader2,
  Minus,
  Palette,
  Quote,
  RemoveFormatting,
  Strikethrough,
  Underline as UnderlineIcon,
} from 'lucide-react';

interface CivitaiRichTextEditorProps {
  value: string;
  placeholder?: string;
  disabled?: boolean;
  onChange: (html: string) => void;
  /** Optional callback to open a local gallery picker for inline image insertion */
  onRequestInsertImage?: () => void;
  /** Shows upload progress spinner on the Insert Gallery Image toolbar button */
  isUploadingImage?: boolean;
  /** Incrementing signal that inserts an uploaded https:// image at the editor cursor */
  insertImageSignal?: { url: string; alt?: string; nonce: number } | null;
  /** Optional extra class applied to the editor container (e.g. taller surface for Articles) */
  editorClassName?: string;
}

const COLOR_SWATCHES = [
  { label: 'White', value: '#f4f4f5' },
  { label: 'Muted', value: '#a1a1aa' },
  { label: 'Indigo', value: '#818cf8' },
  { label: 'Sky', value: '#38bdf8' },
  { label: 'Emerald', value: '#34d399' },
  { label: 'Amber', value: '#fbbf24' },
  { label: 'Rose', value: '#fb7185' },
  { label: 'Violet', value: '#c084fc' },
];

/** Normalizes and validates user-entered link URLs to safe web/mailto protocols only. */
function sanitizeLinkUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

/** TipTap v3 sets `editor.schema = null` on destroy; guard every access against stale destroyed instances. */
function isLiveEditor(instance: Editor | null | undefined): instance is Editor {
  return Boolean(instance && !instance.isDestroyed && instance.schema);
}

/**
 * TipTap-based WYSIWYG rich-text editor producing Civitai-compatible sanitized HTML
 * (headings, inline emphasis, code blocks, text color, lists, alignment, rules, and links).
 */
export const CivitaiRichTextEditor: React.FC<CivitaiRichTextEditorProps> = ({
  value,
  placeholder = 'Write a caption or notes for the initial sample post…',
  disabled = false,
  onChange,
  onRequestInsertImage,
  isUploadingImage = false,
  insertImageSignal = null,
  editorClassName = '',
}) => {
  const [showColorMenu, setShowColorMenu] = useState(false);
  const [showLinkInput, setShowLinkInput] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);

  const normalizedValue = typeof value === 'string' ? value : '';

  const editor = useEditor({
    // Defer instance creation to mount effect to avoid TipTap v3's 1ms pre-mount destroy race under Suspense
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        link: {
          openOnClick: false,
          autolink: true,
          protocols: ['http', 'https', 'mailto'],
          HTMLAttributes: {
            rel: 'noopener noreferrer nofollow',
            target: '_blank',
          },
        },
      }),
      TextStyle,
      Color,
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      Placeholder.configure({ placeholder }),
      // Extended Civitai image node (resolves UUIDs & preserves custom attributes) + lossless preserved widget blocks
      CivitaiImage.configure({
        allowBase64: false,
        HTMLAttributes: {
          referrerpolicy: 'no-referrer',
        },
      }),
      CivitaiPreservedBlock,
    ],
    content: normalizedValue,
    editable: !disabled,
    onUpdate: ({ editor: instance }) => {
      if (!isLiveEditor(instance)) return;
      onChange(instance.isEmpty ? '' : instance.getHTML());
    },
  });

  const liveEditor = isLiveEditor(editor) ? editor : null;

  // Sync editable flag when submission starts/ends without firing a spurious onUpdate
  useEffect(() => {
    if (isLiveEditor(editor) && editor.isEditable !== !disabled) {
      editor.setEditable(!disabled, false);
    }
  }, [editor, disabled]);

  // Sync external clears/resets (e.g. switching LoRA or loading an existing article/model post)
  useEffect(() => {
    if (!isLiveEditor(editor)) return;
    const currentHtml = editor.isEmpty ? '' : editor.getHTML();
    if (normalizedValue !== currentHtml) {
      editor.commands.setContent(normalizedValue, { emitUpdate: false });
    }
  }, [editor, normalizedValue]);

  // Insert uploaded gallery images when parent dispatches a new insertImageSignal
  useEffect(() => {
    if (!isLiveEditor(editor) || !insertImageSignal?.url) return;
    if (!/^https:\/\//i.test(insertImageSignal.url)) return;
    editor
      .chain()
      .focus()
      .setImage({
        src: insertImageSignal.url,
        alt: insertImageSignal.alt || 'Gallery image',
      })
      .run();
  }, [editor, insertImageSignal?.nonce]);

  const openLinkPopover = () => {
    if (!liveEditor || disabled) return;
    const existingHref = String(liveEditor.getAttributes('link').href || '');
    setLinkUrl(existingHref);
    setLinkError(null);
    setShowColorMenu(false);
    setShowLinkInput((prev) => !prev);
  };

  const applyLink = () => {
    if (!liveEditor) return;
    if (!linkUrl.trim()) {
      liveEditor.chain().focus().extendMarkRange('link').unsetLink().run();
      setShowLinkInput(false);
      setLinkError(null);
      return;
    }
    const safeUrl = sanitizeLinkUrl(linkUrl);
    if (!safeUrl) {
      setLinkError('Enter a valid http(s) or mailto URL.');
      return;
    }
    liveEditor.chain().focus().extendMarkRange('link').setLink({ href: safeUrl }).run();
    setShowLinkInput(false);
    setLinkError(null);
  };

  const btnClass = (active = false) =>
    `inline-flex items-center justify-center h-7 min-w-7 px-1.5 rounded text-xs transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
      active
        ? 'bg-indigo-600/25 text-indigo-200 border border-indigo-500/50'
        : 'text-zinc-300 hover:text-zinc-100 hover:bg-zinc-800 border border-transparent'
    }`;

  const groupClass = 'inline-flex items-center gap-0.5 p-0.5 rounded-md bg-zinc-950 border border-zinc-800/90';

  const activeColor = (liveEditor?.getAttributes('textStyle')?.color as string | undefined) || null;

  return (
    <div
      className={`rounded-lg bg-zinc-900 border border-zinc-800 focus-within:border-indigo-500 transition-colors overflow-hidden ${
        disabled ? 'opacity-60' : ''
      }`}
    >
      {/* Formatting toolbar */}
      <div className="px-2 py-1.5 bg-zinc-950/80 border-b border-zinc-800 flex flex-wrap items-center gap-1.5">
        {/* Headings */}
        <div className={groupClass}>
          {([1, 2, 3] as const).map((level) => (
            <button
              key={level}
              type="button"
              disabled={!liveEditor || disabled}
              title={`Heading ${level}`}
              onClick={() => liveEditor?.chain().focus().toggleHeading({ level }).run()}
              className={btnClass(liveEditor?.isActive('heading', { level }))}
            >
              <span className="font-mono text-[11px] font-semibold">H{level}</span>
            </button>
          ))}
        </div>

        {/* Inline formatting + color */}
        <div className={groupClass}>
          <button
            type="button"
            disabled={!liveEditor || disabled}
            title="Bold"
            onClick={() => liveEditor?.chain().focus().toggleBold().run()}
            className={btnClass(liveEditor?.isActive('bold'))}
          >
            <Bold className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!liveEditor || disabled}
            title="Italic"
            onClick={() => liveEditor?.chain().focus().toggleItalic().run()}
            className={btnClass(liveEditor?.isActive('italic'))}
          >
            <Italic className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!liveEditor || disabled}
            title="Underline"
            onClick={() => liveEditor?.chain().focus().toggleUnderline().run()}
            className={btnClass(liveEditor?.isActive('underline'))}
          >
            <UnderlineIcon className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!liveEditor || disabled}
            title="Strikethrough"
            onClick={() => liveEditor?.chain().focus().toggleStrike().run()}
            className={btnClass(liveEditor?.isActive('strike'))}
          >
            <Strikethrough className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!liveEditor || disabled}
            title="Clear formatting"
            onClick={() => liveEditor?.chain().focus().unsetAllMarks().clearNodes().run()}
            className={btnClass(false)}
          >
            <RemoveFormatting className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!liveEditor || disabled}
            title="Inline code"
            onClick={() => liveEditor?.chain().focus().toggleCode().run()}
            className={btnClass(liveEditor?.isActive('code'))}
          >
            <Code className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!liveEditor || disabled}
            title="Code block"
            onClick={() => liveEditor?.chain().focus().toggleCodeBlock().run()}
            className={btnClass(liveEditor?.isActive('codeBlock'))}
          >
            <Code2 className="w-3.5 h-3.5" />
          </button>

          {/* Text color picker */}
          <div className="relative">
            <button
              type="button"
              disabled={!liveEditor || disabled}
              title="Text color"
              onClick={() => {
                setShowLinkInput(false);
                setShowColorMenu((prev) => !prev);
              }}
              className={btnClass(Boolean(activeColor) || showColorMenu)}
            >
              <Palette className="w-3.5 h-3.5" style={activeColor ? { color: activeColor } : undefined} />
            </button>
            {showColorMenu && (
              <div className="absolute left-0 top-full mt-1 z-20 p-2 rounded-lg bg-zinc-950 border border-zinc-700 shadow-xl flex items-center gap-1.5">
                {COLOR_SWATCHES.map((swatch) => (
                  <button
                    key={swatch.value}
                    type="button"
                    title={swatch.label}
                    onClick={() => {
                      liveEditor?.chain().focus().setColor(swatch.value).run();
                      setShowColorMenu(false);
                    }}
                    className="w-5 h-5 rounded border border-zinc-700 hover:scale-110 transition-transform cursor-pointer"
                    style={{ backgroundColor: swatch.value }}
                  />
                ))}
                <button
                  type="button"
                  onClick={() => {
                    liveEditor?.chain().focus().unsetColor().run();
                    setShowColorMenu(false);
                  }}
                  className="px-1.5 py-0.5 text-[10px] text-zinc-400 hover:text-zinc-100 cursor-pointer"
                >
                  Reset
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Lists, quote & divider */}
        <div className={groupClass}>
          <button
            type="button"
            disabled={!liveEditor || disabled}
            title="Bullet list"
            onClick={() => liveEditor?.chain().focus().toggleBulletList().run()}
            className={btnClass(liveEditor?.isActive('bulletList'))}
          >
            <List className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!liveEditor || disabled}
            title="Numbered list"
            onClick={() => liveEditor?.chain().focus().toggleOrderedList().run()}
            className={btnClass(liveEditor?.isActive('orderedList'))}
          >
            <ListOrdered className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!liveEditor || disabled}
            title="Quote"
            onClick={() => liveEditor?.chain().focus().toggleBlockquote().run()}
            className={btnClass(liveEditor?.isActive('blockquote'))}
          >
            <Quote className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!liveEditor || disabled}
            title="Horizontal divider"
            onClick={() => liveEditor?.chain().focus().setHorizontalRule().run()}
            className={btnClass(false)}
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Alignment */}
        <div className={groupClass}>
          <button
            type="button"
            disabled={!liveEditor || disabled}
            title="Align left"
            onClick={() => liveEditor?.chain().focus().setTextAlign('left').run()}
            className={btnClass(liveEditor?.isActive({ textAlign: 'left' }))}
          >
            <AlignLeft className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!liveEditor || disabled}
            title="Align center"
            onClick={() => liveEditor?.chain().focus().setTextAlign('center').run()}
            className={btnClass(liveEditor?.isActive({ textAlign: 'center' }))}
          >
            <AlignCenter className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!liveEditor || disabled}
            title="Align right"
            onClick={() => liveEditor?.chain().focus().setTextAlign('right').run()}
            className={btnClass(liveEditor?.isActive({ textAlign: 'right' }))}
          >
            <AlignRight className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Links */}
        <div className={groupClass}>
          <button
            type="button"
            disabled={!liveEditor || disabled}
            title="Insert or edit link"
            onClick={openLinkPopover}
            className={btnClass(liveEditor?.isActive('link') || showLinkInput)}
          >
            <Link2 className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            disabled={!liveEditor || disabled || !liveEditor?.isActive('link')}
            title="Remove link"
            onClick={() => liveEditor?.chain().focus().unsetLink().run()}
            className={btnClass(false)}
          >
            <Link2Off className="w-3.5 h-3.5" />
          </button>
        </div>

        {/* Optional gallery image insertion (used by Civitai Articles editor) */}
        {onRequestInsertImage && (
          <div className={groupClass}>
            <button
              type="button"
              disabled={!liveEditor || disabled || isUploadingImage}
              title="Upload and insert an image from your Couchy gallery"
              onClick={onRequestInsertImage}
              className="inline-flex items-center gap-1.5 h-7 px-2 rounded text-[11px] font-medium text-indigo-200 hover:bg-indigo-600/25 border border-transparent hover:border-indigo-500/40 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {isUploadingImage ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-300" />
              ) : (
                <ImagePlus className="w-3.5 h-3.5 text-indigo-300" />
              )}
              <span>{isUploadingImage ? 'Uploading…' : 'Insert Gallery Image'}</span>
            </button>
          </div>
        )}
      </div>

      {/* Inline link URL bar (avoids window.prompt inside iframe) */}
      {showLinkInput && (
        <div className="px-2.5 py-2 bg-zinc-950 border-b border-zinc-800 flex flex-wrap items-center gap-2">
          <input
            type="url"
            value={linkUrl}
            onChange={(e) => {
              setLinkUrl(e.target.value);
              setLinkError(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                applyLink();
              } else if (e.key === 'Escape') {
                setShowLinkInput(false);
              }
            }}
            placeholder="https://civitai.com/..."
            className="flex-1 min-w-[200px] px-2.5 py-1 rounded-md bg-zinc-900 border border-zinc-700 focus:border-indigo-500 focus:outline-none text-xs text-zinc-100 placeholder:text-zinc-500"
            autoFocus
          />
          <button
            type="button"
            onClick={applyLink}
            className="px-2.5 py-1 rounded-md bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-medium cursor-pointer"
          >
            Apply
          </button>
          <button
            type="button"
            onClick={() => {
              setShowLinkInput(false);
              setLinkError(null);
            }}
            className="px-2 py-1 text-[11px] text-zinc-400 hover:text-zinc-200 cursor-pointer"
          >
            Cancel
          </button>
          {linkError && <span className="w-full text-[11px] text-rose-400">{linkError}</span>}
        </div>
      )}

      {/* Rich text surface */}
      <EditorContent
        editor={liveEditor}
        className={`civitai-rich-editor ${editorClassName}`.trim()}
      />
    </div>
  );
};
