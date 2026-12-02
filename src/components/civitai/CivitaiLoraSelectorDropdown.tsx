import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, ChevronDown, Layers, Search } from 'lucide-react';
import type { CharacterProfile } from '../../shared/types.ts';
import type { CivitaiLocalLoraUploadCandidate } from '../../shared/civitaiUploadTypes.ts';
import { CharacterPortraitImage } from '../character/CharacterPortraitImage.tsx';
import { formatFileSize, resolveLoraPortrait } from './civitaiUploadHelpers.ts';

interface CivitaiLoraSelectorDropdownProps {
  loras: CivitaiLocalLoraUploadCandidate[];
  selectedModelId: number | null;
  characters: CharacterProfile[];
  disabled?: boolean;
  onSelect: (lora: CivitaiLocalLoraUploadCandidate) => void;
}

/**
 * Searchable dropdown for picking a local LoRA to upload to Civitai,
 * displaying each LoRA's linked character portrait, file size, and Civitai link state.
 */
export const CivitaiLoraSelectorDropdown: React.FC<CivitaiLoraSelectorDropdownProps> = ({
  loras,
  selectedModelId,
  characters,
  disabled = false,
  onSelect,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [onlyUnuploaded, setOnlyUnuploaded] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const charactersById = useMemo(() => {
    const map = new Map<number, CharacterProfile>();
    for (const c of characters) map.set(c.id, c);
    return map;
  }, [characters]);

  const selectedLora = useMemo(
    () => loras.find((item) => item.modelId === selectedModelId) ?? null,
    [loras, selectedModelId]
  );

  // Close popover on outside click or Escape key
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (open) {
      requestAnimationFrame(() => searchInputRef.current?.focus());
    }
  }, [open]);

  const filteredLoras = useMemo(() => {
    const q = query.trim().toLowerCase();
    return loras
      .filter((item) => {
        if (onlyUnuploaded && item.isOwnCivitaiUpload) return false;
        if (!q) return true;
        return (
          item.name.toLowerCase().includes(q) ||
          (item.nickname ?? '').toLowerCase().includes(q) ||
          item.filename.toLowerCase().includes(q) ||
          (item.linkedCharacter?.name ?? '').toLowerCase().includes(q) ||
          item.triggerWords.some((tw) => tw.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => {
        // Prefer local-file-ready items, then unuploaded items, then character-linked items
        if (a.hasLocalFile !== b.hasLocalFile) return a.hasLocalFile ? -1 : 1;
        if (a.isOwnCivitaiUpload !== b.isOwnCivitaiUpload) return a.isOwnCivitaiUpload ? 1 : -1;
        if (Boolean(a.linkedCharacter) !== Boolean(b.linkedCharacter)) {
          return a.linkedCharacter ? -1 : 1;
        }
        return (a.linkedCharacter?.name || a.name).localeCompare(
          b.linkedCharacter?.name || b.name
        );
      });
  }, [loras, query, onlyUnuploaded]);

  const selectedPortrait = selectedLora
    ? resolveLoraPortrait(selectedLora, charactersById)
    : { src: null, crop: null };

  const renderStatusText = (item: CivitaiLocalLoraUploadCandidate) => {
    if (!item.hasLocalFile) {
      return <span className="text-rose-400">File missing</span>;
    }
    if (item.isOwnCivitaiUpload) {
      return <span className="text-amber-300">On Civitai</span>;
    }
    return <span className="text-emerald-400">Ready</span>;
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        className="w-full flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-700 text-left transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {selectedLora ? (
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-lg overflow-hidden bg-zinc-900 border border-zinc-800 flex items-center justify-center shrink-0">
              {selectedPortrait.src ? (
                <CharacterPortraitImage
                  src={selectedPortrait.src}
                  alt={selectedLora.linkedCharacter?.name || selectedLora.name}
                  crop={selectedPortrait.crop}
                  className="w-full h-full object-cover"
                  iconClassName="w-4 h-4 text-zinc-500"
                />
              ) : (
                <Layers className="w-4 h-4 text-zinc-500" />
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-xs font-medium text-zinc-100 truncate">
                  {selectedLora.linkedCharacter?.name || selectedLora.nickname || selectedLora.name}
                </span>
                <span className="text-[11px] font-mono tabular-nums text-zinc-500 shrink-0">
                  {formatFileSize(selectedLora.fileSize)}
                </span>
              </div>
              <div className="text-[11px] text-zinc-400 truncate flex items-center gap-1.5">
                <span className="font-mono truncate">{selectedLora.filename}</span>
                <span className="text-zinc-600">·</span>
                {renderStatusText(selectedLora)}
              </div>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2.5 text-zinc-400 py-1">
            <Layers className="w-4 h-4 text-zinc-500 shrink-0" />
            <span>Select a local LoRA to upload…</span>
          </div>
        )}
        <ChevronDown
          className={`w-4 h-4 text-zinc-500 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {selectedLora && !selectedLora.hasLocalFile && (
        <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-rose-300">
          <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
          <span>
            Local file not found in configured ComfyUI/local models directories. Re-scan models or verify file path.
          </span>
        </div>
      )}

      {open && (
        <div className="absolute z-30 left-0 right-0 mt-1.5 rounded-xl bg-zinc-950 border border-zinc-700/90 shadow-2xl overflow-hidden">
          {/* Search & filter header */}
          <div className="p-2.5 border-b border-zinc-800 flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[180px]">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search LoRA, character, filename, or trigger…"
                className="w-full pl-8 pr-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 focus:border-indigo-500 focus:outline-none text-xs text-zinc-100 placeholder:text-zinc-500"
              />
            </div>
            <div className="inline-flex rounded-lg bg-zinc-900 border border-zinc-800 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setOnlyUnuploaded(false)}
                className={`px-2 py-1 rounded-md cursor-pointer transition-colors ${
                  !onlyUnuploaded ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                All ({loras.length})
              </button>
              <button
                type="button"
                onClick={() => setOnlyUnuploaded(true)}
                className={`px-2 py-1 rounded-md cursor-pointer transition-colors ${
                  onlyUnuploaded ? 'bg-zinc-800 text-zinc-100 font-medium' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                Not uploaded
              </button>
            </div>
          </div>

          {/* Options list */}
          <div className="max-h-72 overflow-y-auto divide-y divide-zinc-800/70">
            {filteredLoras.length === 0 ? (
              <div className="px-4 py-6 text-center text-zinc-500">
                No local LoRAs match your filter.
              </div>
            ) : (
              filteredLoras.map((item) => {
                const portrait = resolveLoraPortrait(item, charactersById);
                const isSelected = item.modelId === selectedModelId;
                const primaryTitle = item.linkedCharacter?.name || item.nickname || item.name;
                return (
                  <button
                    key={item.modelId}
                    type="button"
                    onClick={() => {
                      onSelect(item);
                      setOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-2 text-left transition-colors cursor-pointer ${
                      isSelected ? 'bg-indigo-600/15' : 'hover:bg-zinc-900'
                    }`}
                  >
                    <div className="w-9 h-9 rounded-lg overflow-hidden bg-zinc-900 border border-zinc-800 flex items-center justify-center shrink-0">
                      {portrait.src ? (
                        <CharacterPortraitImage
                          src={portrait.src}
                          alt={primaryTitle}
                          crop={portrait.crop}
                          className="w-full h-full object-cover"
                          iconClassName="w-4 h-4 text-zinc-500"
                          loading="lazy"
                        />
                      ) : (
                        <Layers className="w-4 h-4 text-zinc-500" />
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-zinc-100 truncate">
                          {primaryTitle}
                        </span>
                        <span className="text-[11px] font-mono tabular-nums text-zinc-400 shrink-0">
                          {formatFileSize(item.fileSize)}
                        </span>
                      </div>
                      <div className="text-[11px] text-zinc-400 truncate flex items-center gap-1.5 mt-0.5">
                        <span className="font-mono truncate">{item.filename}</span>
                        {item.baseModel && (
                          <>
                            <span className="text-zinc-600">·</span>
                            <span className="shrink-0">{item.baseModel}</span>
                          </>
                        )}
                        <span className="text-zinc-600">·</span>
                        <span className="shrink-0">{renderStatusText(item)}</span>
                      </div>
                    </div>

                    {isSelected && <Check className="w-4 h-4 text-indigo-400 shrink-0" />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};
