import type React from 'react';
import { useEffect } from 'react';

interface UseInspectorKeyboardShortcutsParams {
  seriesItemCount: number;
  pendingGhostCount: number;
  isFullScreen: boolean;
  isSplitMode: boolean;
  showComparePicker: boolean;
  showSeriesMiniGallery: boolean;
  showShortcutsHelp: boolean;
  setIsFullScreen: React.Dispatch<React.SetStateAction<boolean>>;
  setLoupeEnabled: React.Dispatch<React.SetStateAction<boolean>>;
  setIsSplitMode: React.Dispatch<React.SetStateAction<boolean>>;
  setShowComparePicker: React.Dispatch<React.SetStateAction<boolean>>;
  setShowSeriesMiniGallery: React.Dispatch<React.SetStateAction<boolean>>;
  setShowShortcutsHelp: React.Dispatch<React.SetStateAction<boolean>>;
  onClose: () => void;
  handlePrevPhoto?: () => void;
  handleNextPhoto?: () => void;
  handlePrevStack?: () => void;
  handleNextStack?: () => void;
  handleRateActiveImage: (rating: number) => Promise<void>;
  handleToggleFavoriteActiveImage: () => Promise<void>;
  handleRejectActiveImage: (autoAdvance: boolean) => Promise<void>;
}

/**
 * Registers global inspector keyboard shortcuts while respecting focused inputs,
 * QuickGen modals, and layered Escape dismissal order.
 */
export function useInspectorKeyboardShortcuts({
  seriesItemCount,
  pendingGhostCount,
  isFullScreen,
  isSplitMode,
  showComparePicker,
  showSeriesMiniGallery,
  showShortcutsHelp,
  setIsFullScreen,
  setLoupeEnabled,
  setIsSplitMode,
  setShowComparePicker,
  setShowSeriesMiniGallery,
  setShowShortcutsHelp,
  onClose,
  handlePrevPhoto,
  handleNextPhoto,
  handlePrevStack,
  handleNextStack,
  handleRateActiveImage,
  handleToggleFavoriteActiveImage,
  handleRejectActiveImage,
}: UseInspectorKeyboardShortcutsParams) {
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        (target &&
          (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) ||
            target.isContentEditable ||
            Boolean(target.closest('[data-quickgen-root="true"]')))) ||
        Boolean(document.querySelector('[data-quickgen-modal="true"]'))
      ) {
        return;
      }

      if (e.key === 'Escape') {
        if (showShortcutsHelp) {
          setShowShortcutsHelp(false);
        } else if (showComparePicker) {
          setShowComparePicker(false);
        } else if (showSeriesMiniGallery) {
          setShowSeriesMiniGallery(false);
        } else if (isSplitMode) {
          setIsSplitMode(false);
        } else if (isFullScreen) {
          setIsFullScreen(false);
        } else {
          onClose();
        }
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (showComparePicker || isSplitMode) return;

      if (e.key === 's' || e.key === 'S') {
        const hasStack = seriesItemCount > 1 || pendingGhostCount > 0;
        if (hasStack || showSeriesMiniGallery) {
          e.preventDefault();
          setShowSeriesMiniGallery((prev) => !prev);
        }
        return;
      }

      if (showSeriesMiniGallery) return;

      if (e.key === '?') {
        e.preventDefault();
        setShowShortcutsHelp((prev) => !prev);
        return;
      }

      if (e.key === 'ArrowLeft' && handlePrevPhoto) {
        e.preventDefault();
        handlePrevPhoto();
        return;
      }
      if (e.key === 'ArrowRight' && handleNextPhoto) {
        e.preventDefault();
        handleNextPhoto();
        return;
      }

      if (e.key === '[' && handlePrevStack) {
        e.preventDefault();
        handlePrevStack();
        return;
      }
      if (e.key === ']' && handleNextStack) {
        e.preventDefault();
        handleNextStack();
        return;
      }

      if (e.key >= '0' && e.key <= '5') {
        e.preventDefault();
        void handleRateActiveImage(Number(e.key));
        return;
      }

      if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        void handleToggleFavoriteActiveImage();
        return;
      }

      if (e.key === 'x' || e.key === 'X' || e.key === 'Delete') {
        e.preventDefault();
        void handleRejectActiveImage(true);
        return;
      }

      if (e.key === 'l' || e.key === 'L') {
        e.preventDefault();
        setLoupeEnabled((prev) => !prev);
        return;
      }

      if (e.key === ' ') {
        e.preventDefault();
        setIsFullScreen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [
    handleNextPhoto,
    handleNextStack,
    handlePrevPhoto,
    handlePrevStack,
    handleRateActiveImage,
    handleRejectActiveImage,
    handleToggleFavoriteActiveImage,
    isFullScreen,
    isSplitMode,
    onClose,
    pendingGhostCount,
    seriesItemCount,
    setIsFullScreen,
    setIsSplitMode,
    setLoupeEnabled,
    setShowComparePicker,
    setShowSeriesMiniGallery,
    setShowShortcutsHelp,
    showComparePicker,
    showSeriesMiniGallery,
    showShortcutsHelp,
  ]);
}
