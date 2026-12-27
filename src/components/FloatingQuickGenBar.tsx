import React, { useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, ImagePlus, Loader2, X } from 'lucide-react';
import { DEFAULT_PILL_TYPE_SETTINGS } from '../shared/pillSettings.ts';
import type {
  CharacterProfile,
  LoraExplorerItem,
  LoraPreset,
  ModelInventoryItem,
  PillTypeSettings,
  WorkflowLibraryItem,
} from '../shared/types.ts';
import { isCivitaiShareUrl, type QuickGenPrefill } from './quickgen/quickGenUtils.ts';
import { QuickGenAttachmentsBar } from './quickgen/QuickGenAttachmentsBar.tsx';
import { QuickGenControlBar } from './quickgen/QuickGenControlBar.tsx';
import { QuickGenConversationView } from './quickgen/QuickGenConversationView.tsx';
import { QuickGenHashtagPopover } from './quickgen/QuickGenHashtagPopover.tsx';
import { QuickGenMentionPopover } from './quickgen/QuickGenMentionPopover.tsx';
import { QuickGenMinimizedDock } from './quickgen/QuickGenMinimizedDock.tsx';
import { QuickGenSettingsPopover } from './quickgen/QuickGenSettingsPopover.tsx';
import { useQuickGenHashtags } from './quickgen/useQuickGenHashtags.ts';
import { useQuickGenMentions } from './quickgen/useQuickGenMentions.ts';
import { useQuickGenSubmit } from './quickgen/useQuickGenSubmit.ts';
import { useQuickGenViewportAndDismiss } from './quickgen/useQuickGenViewportAndDismiss.ts';
import type { QuickGenLibraryTag } from '../shared/quickGenTagUtils.ts';

export type { QuickGenPrefill };

interface FloatingQuickGenBarProps {
  characters: CharacterProfile[];
  loras?: LoraExplorerItem[];
  models?: ModelInventoryItem[];
  presets?: LoraPreset[];
  tags?: QuickGenLibraryTag[];
  workflows: WorkflowLibraryItem[];
  prefillPayload?: QuickGenPrefill | null;
  onClearPrefill?: () => void;
  onRefreshAll: () => Promise<void>;
  onPushToast: (text: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  lmStudioOnline?: boolean;
  pillTypeSettings?: PillTypeSettings;
  isInspectorOpen?: boolean;
  lastIndexedAt?: number | null;
}

/**
 * Floating Quick Generation Dock with @character / @lora mentions,
 * drag-and-drop image interrogation, resolution settings, and interactive Local LLM Agent mode.
 * On mobile viewports (<768px), collapses by default and expands into a full-screen isolated sheet.
 */
export const FloatingQuickGenBar: React.FC<FloatingQuickGenBarProps> = ({
  characters,
  loras = [],
  models = [],
  presets = [],
  tags = [],
  workflows,
  prefillPayload,
  onClearPrefill,
  onRefreshAll,
  onPushToast,
  lmStudioOnline = true,
  pillTypeSettings = DEFAULT_PILL_TYPE_SETTINGS,
  isInspectorOpen = false,
  lastIndexedAt = null,
}) => {
  const [isDragOver, setIsDragOver] = useState(false);

  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const submitState = useQuickGenSubmit({
    loras,
    presets,
    workflows,
    prefillPayload,
    lmStudioOnline,
    onRefreshAll,
    onPushToast,
    onClearPrefill,
    inputRef,
    isInspectorOpen,
    lastIndexedAt,
  });

  const mentions = useQuickGenMentions({
    characters,
    loras,
    models,
    presets,
    prompt: submitState.prompt,
    setPrompt: submitState.setPrompt,
    attachedCharacters: submitState.attachedCharacters,
    setAttachedCharacters: submitState.setAttachedCharacters,
    setCharacterLoraStrengths: submitState.setCharacterLoraStrengths,
    setAttachedCheckpoint: submitState.setAttachedCheckpoint,
    setAttachedLoras: submitState.setAttachedLoras,
    setRemovedLoraKeys: submitState.setRemovedLoraKeys,
    onApplyPreset: submitState.applyPreset,
    onPushToast,
    setShowSettingsMenu: submitState.setShowSettingsMenu,
    pillTypeSettings,
    inputRef,
  });

  const hashtags = useQuickGenHashtags({
    availableTags: tags,
    prompt: submitState.prompt,
    setPrompt: submitState.setPrompt,
    attachedTags: submitState.attachedTags,
    setAttachedTags: submitState.setAttachedTags,
    setShowSettingsMenu: submitState.setShowSettingsMenu,
    closeMentions: () => mentions.setMentionOpen(false),
    onPushToast,
    inputRef,
  });

  const resetPickers = () => {
    mentions.resetMentions();
    hashtags.resetHashtags();
  };

  const hasDraft =
    submitState.prompt.trim().length > 0 ||
    submitState.attachedCharacters.length > 0 ||
    Boolean(submitState.attachedPreset) ||
    Boolean(submitState.attachedCheckpoint) ||
    submitState.attachedLoras.length > 0 ||
    submitState.attachedTags.length > 0 ||
    submitState.chatMessages.length > 0;

  const { isMobile } = useQuickGenViewportAndDismiss({
    containerRef,
    isMinimized: submitState.isMinimized,
    setIsMinimized: submitState.setIsMinimized,
    isInspectorOpen,
    hasPrefillPayload: Boolean(prefillPayload),
    hasDraft,
    mentionOpen: mentions.mentionOpen,
    setMentionOpen: mentions.setMentionOpen,
    hashtagOpen: hashtags.hashtagOpen,
    setHashtagOpen: hashtags.setHashtagOpen,
    showSettingsMenu: submitState.showSettingsMenu,
    setShowSettingsMenu: submitState.setShowSettingsMenu,
  });

  const isPromptExpanded =
    !submitState.agentEnabled &&
    (submitState.isPromptFocused || submitState.prompt.trim().length > 0);

  const handleCloseDock = () => {
    submitState.setIsMinimized(true);
    mentions.setMentionOpen(false);
    hashtags.resetHashtags();
    submitState.setShowSettingsMenu(false);
  };

  const handlePromptChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const val = e.target.value;
    const cursor = e.target.selectionStart ?? val.length;
    mentions.handlePromptChange(e);
    hashtags.syncHashtagFromInput(val, cursor);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (hashtags.handleHashtagKeyDown(e)) return;
    if (mentions.handleMentionKeyDown(e)) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submitState.handleSubmit(resetPickers);
    }
  };

  if (submitState.isMinimized) {
    return (
      <QuickGenMinimizedDock
        containerRef={containerRef}
        isInspectorOpen={isInspectorOpen}
        prompt={submitState.prompt}
        isRollingRandom={submitState.isRollingRandom}
        isSubmitting={submitState.isSubmitting}
        isChatting={submitState.isChatting}
        onExpand={() => {
          submitState.setIsMinimized(false);
          mentions.setMentionOpen(false);
          hashtags.resetHashtags();
          submitState.setShowSettingsMenu(false);
        }}
        onRandomRoll={submitState.handleRandomRoll}
      />
    );
  }

  const cardShouldFillMobile =
    !mentions.mentionOpen && !hashtags.hashtagOpen && !submitState.showSettingsMenu;
  const hasClearableContent =
    submitState.prompt.length > 0 ||
    submitState.attachedCharacters.length > 0 ||
    Boolean(submitState.attachedPreset) ||
    Boolean(submitState.attachedCheckpoint) ||
    Boolean(submitState.stackSourceLabel) ||
    submitState.hasInspirationImage ||
    submitState.attachedLoras.length > 0 ||
    submitState.attachedTags.length > 0 ||
    submitState.chatMessages.length > 0;

  return (
    <div
      ref={containerRef}
      data-quickgen-root="true"
      data-quickgen-modal={isMobile ? 'true' : undefined}
      role={isMobile ? 'dialog' : undefined}
      aria-modal={isMobile ? true : undefined}
      aria-label={isMobile ? 'Quick Generation' : undefined}
      className={`fixed left-0 right-0 top-[var(--quickgen-vv-top,0px)] h-[var(--quickgen-vv-height,100dvh)] w-full max-w-[100vw] flex flex-col bg-zinc-950 overscroll-none md:inset-auto md:left-1/2 md:-translate-x-1/2 md:w-[94vw] md:max-w-2xl md:h-auto md:block md:bg-transparent md:overscroll-contain ${
        isInspectorOpen ? 'z-[60] md:bottom-14 md:z-[60]' : 'z-50 md:bottom-5 md:z-40'
      }`}
    >
      {/* Desktop Minimize Toggle Tab */}
      <div className="hidden md:flex justify-center -mb-px px-2">
        <button
          type="button"
          onClick={handleCloseDock}
          className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-t-xl bg-zinc-900/98 border-t border-x border-zinc-800 text-xs font-medium text-zinc-300 hover:text-white transition-colors shadow-lg cursor-pointer select-none max-w-full"
          title="Minimize Generation Dock"
        >
          <ChevronDown className="w-3.5 h-3.5 text-zinc-400 shrink-0" />
          <span className="text-[10px] text-zinc-400 uppercase tracking-wider font-semibold">
            Quick Gen
          </span>
        </button>
      </div>

      {/* Mobile Full-Screen Header: Return Arrow (left) & Small X (upper-right) */}
      <div className="flex md:hidden items-center justify-between px-3.5 py-2.5 border-b border-zinc-800/80 bg-zinc-950 shrink-0">
        <button
          type="button"
          onClick={handleCloseDock}
          className="inline-flex items-center gap-2 py-1 pr-2 text-xs font-semibold text-zinc-200 hover:text-white cursor-pointer"
          aria-label="Return to gallery"
          title="Return to gallery"
        >
          <ArrowLeft className="w-4 h-4 text-indigo-400 shrink-0" />
          <span>Quick Gen</span>
        </button>

        <button
          type="button"
          onClick={handleCloseDock}
          className="p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-900 transition-colors cursor-pointer"
          aria-label="Close Quick Gen"
          title="Close Quick Gen"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {!mentions.mentionOpen && !hashtags.hashtagOpen && submitState.showSettingsMenu && (
        <div className="flex-1 md:hidden" onClick={() => submitState.setShowSettingsMenu(false)} />
      )}

      {hashtags.hashtagOpen && !mentions.mentionOpen && (
        <QuickGenHashtagPopover
          entries={hashtags.hashtagEntries}
          activeIndex={hashtags.activeIndex}
          query={hashtags.hashtagQuery}
          onHoverIndex={hashtags.setActiveIndex}
          onSelect={hashtags.handleSelectHashtag}
          onClose={hashtags.resetHashtags}
        />
      )}

      {mentions.mentionOpen && (
        <QuickGenMentionPopover
          entries={mentions.mentionEntries}
          counts={mentions.mentionCounts}
          activeTab={mentions.mentionTab}
          activeIndex={mentions.activeIndex}
          query={mentions.mentionQuery}
          highlightedEntry={mentions.highlightedEntry}
          pillTypeSettings={pillTypeSettings}
          onQueryChange={(q) => {
            mentions.setMentionQuery(q);
            mentions.setActiveIndex(0);
          }}
          onTabChange={(tab) => {
            mentions.setMentionTab(tab);
            mentions.setActiveIndex(0);
          }}
          onHoverIndex={mentions.setActiveIndex}
          onSelect={mentions.handleSelectMention}
          onClose={() => mentions.setMentionOpen(false)}
        />
      )}

      {submitState.showSettingsMenu && (
        <QuickGenSettingsPopover
          aspectRatio={submitState.aspectRatio}
          megapixels={submitState.megapixels}
          workflowDefaultMp={submitState.workflowDefaultMp}
          steps={submitState.steps}
          workflowDefaultSteps={submitState.workflowDefaultSteps}
          batchCount={submitState.batchCount}
          agentEnabled={submitState.agentEnabled}
          onChangeAspectRatio={submitState.setAspectRatio}
          onChangeMegapixels={submitState.setMegapixels}
          onChangeSteps={submitState.setSteps}
          onChangeBatchCount={submitState.setBatchCount}
        />
      )}

      {/* Main Floating Quick Generation Box (or bottom-pinned composer in mobile overlay) */}
      <div
        onDragOver={(e) => {
          if (e.dataTransfer?.types?.includes('Files')) {
            e.preventDefault();
            if (lmStudioOnline && !submitState.isInterrogating) {
              setIsDragOver(true);
            }
          }
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            setIsDragOver(false);
          }
        }}
        onDrop={async (e) => {
          e.preventDefault();
          setIsDragOver(false);
          const droppedFile = e.dataTransfer?.files?.[0];
          if (droppedFile) {
            await submitState.handleInterrogateImageFile(droppedFile);
          }
        }}
        className={`w-full max-w-full overflow-hidden bg-zinc-900/98 backdrop-blur-2xl px-3.5 sm:px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] md:pb-3 border-t md:border md:rounded-3xl border-zinc-800/90 shadow-2xl md:transition-all md:duration-300 ${
          cardShouldFillMobile
            ? 'flex-1 min-h-0 flex flex-col justify-between md:block'
            : 'shrink-0'
        } ${
          isDragOver
            ? 'border-t-amber-400 md:border-amber-400 ring-2 ring-amber-400/50 shadow-amber-500/20'
            : submitState.isHighlighted
            ? 'border-t-indigo-500 md:border-indigo-500 ring-2 ring-indigo-500/40 shadow-indigo-500/20'
            : ''
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) {
              await submitState.handleInterrogateImageFile(file);
            }
          }}
        />

        <div className={cardShouldFillMobile ? 'flex-1 min-h-0 flex flex-col md:block' : ''}>
          {(submitState.isInterrogating || submitState.isImportingCivitai || isDragOver) && (
            <div className="mb-2 flex items-center gap-2 px-2.5 py-1 rounded-lg bg-indigo-950/70 border border-indigo-500/40 text-xs text-indigo-200 shrink-0">
              {submitState.isImportingCivitai ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 text-indigo-400 animate-spin shrink-0" />
                  <span>Fetching prompt & installed models from Civitai URL...</span>
                </>
              ) : submitState.isInterrogating ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 text-indigo-400 animate-spin shrink-0" />
                  <span>
                    {submitState.isMatchingFace
                      ? 'Scanning face for Model Match & interrogating image...'
                      : 'Downscaling to 1MP & interrogating image via Local LLM...'}
                  </span>
                </>
              ) : (
                <>
                  <ImagePlus className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                  <span>Drop image to interrogate into prompt (1MP auto-downscale)</span>
                </>
              )}
            </div>
          )}

          <div className="shrink-0">
            <QuickGenAttachmentsBar
              attachedCharacters={submitState.attachedCharacters}
              characterStrengths={submitState.characterLoraStrengths}
              attachedPreset={submitState.attachedPreset}
              attachedCheckpoint={submitState.attachedCheckpoint}
              attachedLoras={submitState.attachedLoras}
              attachedTags={submitState.attachedTags}
              availableTags={tags}
              removedLoraKeys={submitState.removedLoraKeys}
              loras={loras}
              models={models}
              pillTypeSettings={pillTypeSettings}
              stackSourceLabel={submitState.stackSourceLabel}
              inspirationImage={submitState.inspirationImage}
              hasFallbackInspiration={submitState.hasFallbackInspiration}
              onRemoveCharacter={submitState.handleRemoveCharacter}
              onRemovePreset={submitState.handleRemovePreset}
              onRemoveCheckpoint={submitState.handleRemoveCheckpoint}
              onRemoveStackTarget={submitState.handleRemoveStackTarget}
              onRemoveInspiration={submitState.handleRemoveInspiration}
              onRemoveLora={submitState.handleRemoveLora}
              onRemoveTag={submitState.handleRemoveTag}
              onUpdateLoraStrength={submitState.handleUpdateLoraStrength}
              onUpdateCharacterStrength={submitState.handleUpdateCharacterStrength}
            />
          </div>

          {submitState.agentEnabled && !mentions.mentionOpen && !hashtags.hashtagOpen && (
            <QuickGenConversationView
              messages={submitState.chatMessages}
              isChatting={submitState.isChatting}
              expandingMessageId={submitState.expandingMessageId}
              isSubmitting={submitState.isSubmitting}
              batchCount={submitState.batchCount}
              onUpdateProposedPrompt={submitState.handleUpdateProposedPrompt}
              onSubmitPrompt={(messageId, proposedPrompt) =>
                submitState.handleSubmitProposedPrompt(
                  messageId,
                  proposedPrompt,
                  resetPickers
                )
              }
              onPreviewExpand={submitState.handlePreviewExpandConcept}
              onUpdateExpandedShot={submitState.handleUpdateExpandedPrompt}
              onCloseExpandedPreview={submitState.handleCloseExpandedPreview}
              onSubmitExpandedShots={(messageId, prompts, conceptTheme) =>
                submitState.handleSubmitExpandedPrompts(
                  messageId,
                  prompts,
                  conceptTheme,
                  resetPickers
                )
              }
              onClearChat={() => {
                submitState.setChatMessages([]);
                submitState.handleRemoveStackTarget();
              }}
            />
          )}

          {/* Prompt Textarea Row */}
          <div
            className={`flex items-start gap-2 ${
              cardShouldFillMobile && !submitState.agentEnabled
                ? 'flex-1 min-h-0 md:flex-none'
                : 'shrink-0'
            }`}
          >
            <textarea
              ref={inputRef}
              rows={submitState.agentEnabled ? 2 : isPromptExpanded ? 4 : 1}
              value={submitState.prompt}
              onChange={handlePromptChange}
              onFocus={() => submitState.setIsPromptFocused(true)}
              onBlur={() => submitState.setIsPromptFocused(false)}
              onKeyDown={handleKeyDown}
              onPaste={async (e) => {
                const items = e.clipboardData?.items;
                if (items) {
                  for (const item of Array.from(items)) {
                    if (item.type.startsWith('image/')) {
                      const file = item.getAsFile();
                      if (file) {
                        e.preventDefault();
                        await submitState.handleInterrogateImageFile(file);
                        return;
                      }
                    }
                  }
                }
                const pastedText = e.clipboardData?.getData('text/plain')?.trim() || '';
                if (isCivitaiShareUrl(pastedText)) {
                  e.preventDefault();
                  await submitState.handleImportCivitaiUrl(pastedText);
                }
              }}
              placeholder={
                submitState.agentEnabled
                  ? 'Brainstorm your image or set idea with the Agent (Enter to send, @ for model, # for tag)...'
                  : lmStudioOnline
                  ? 'What do you want to create? (Type @ for character/LoRA/model, # for tag, or drop/paste an image)'
                  : 'What do you want to create? (Type @ for character/LoRA/model, or # for tag)'
              }
              className={`w-full bg-transparent text-zinc-100 placeholder-zinc-500 text-base md:text-sm resize-none focus:outline-none leading-relaxed md:transition-[height,min-height] md:duration-200 overflow-y-auto overscroll-contain ${
                submitState.agentEnabled
                  ? 'min-h-[2.75rem] max-h-24'
                  : cardShouldFillMobile
                  ? 'h-full min-h-[4rem] md:h-auto md:min-h-[1.5rem] md:max-h-48'
                  : isPromptExpanded
                  ? 'min-h-[3rem] max-h-24 md:min-h-[5.5rem] md:max-h-48'
                  : 'min-h-[1.5rem] max-h-24'
              }`}
            />
            {hasClearableContent && (
              <button
                type="button"
                onClick={() => submitState.handleClearBox(resetPickers)}
                className="p-1 text-zinc-500 hover:text-zinc-300 cursor-pointer shrink-0 mt-0.5"
                title="Clear prompt & attachments"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        <QuickGenControlBar
          lmStudioOnline={lmStudioOnline}
          mentionOpen={mentions.mentionOpen}
          isInterrogating={submitState.isInterrogating}
          modelMatchEnabled={submitState.modelMatchEnabled}
          isRollingRandom={submitState.isRollingRandom}
          isSubmitting={submitState.isSubmitting}
          isChatting={submitState.isChatting}
          agentEnabled={submitState.agentEnabled}
          aspectRatio={submitState.aspectRatio}
          megapixels={submitState.megapixels}
          steps={submitState.steps}
          workflowDefaultSteps={submitState.workflowDefaultSteps}
          batchCount={submitState.batchCount}
          canSubmit={Boolean(submitState.prompt.trim())}
          onToggleMentions={() => {
            mentions.setMentionOpen((prev) => !prev);
            hashtags.resetHashtags();
            submitState.setShowSettingsMenu(false);
            mentions.setMentionTriggerRange(null);
          }}
          onTriggerImageUpload={() => {
            if (!lmStudioOnline || submitState.isInterrogating) return;
            fileInputRef.current?.click();
          }}
          onToggleModelMatch={() => {
            if (!lmStudioOnline || submitState.isInterrogating) return;
            submitState.toggleModelMatch();
          }}
          onRandomRoll={submitState.handleRandomRoll}
          onToggleAgent={() => {
            if (!lmStudioOnline) return;
            submitState.setAgentEnabled((prev) => {
              const next = !prev;
              if (next) {
                setTimeout(() => {
                  inputRef.current?.focus({ preventScroll: true });
                }, 30);
              }
              return next;
            });
          }}
          onToggleSettings={() => {
            submitState.setShowSettingsMenu((prev) => !prev);
            mentions.setMentionOpen(false);
            hashtags.resetHashtags();
          }}
          onSubmit={() => submitState.handleSubmit(resetPickers)}
        />
      </div>
    </div>
  );
};
