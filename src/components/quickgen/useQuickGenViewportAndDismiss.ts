import type React from 'react';
import { useEffect, useRef, useState } from 'react';

interface UseQuickGenViewportAndDismissParams {
  containerRef: React.RefObject<HTMLDivElement | null>;
  isMinimized: boolean;
  setIsMinimized: React.Dispatch<React.SetStateAction<boolean>>;
  isInspectorOpen: boolean;
  hasPrefillPayload: boolean;
  hasDraft: boolean;
  mentionOpen: boolean;
  setMentionOpen: React.Dispatch<React.SetStateAction<boolean>>;
  hashtagOpen: boolean;
  setHashtagOpen: React.Dispatch<React.SetStateAction<boolean>>;
  showSettingsMenu: boolean;
  setShowSettingsMenu: React.Dispatch<React.SetStateAction<boolean>>;
}

/**
 * Manages mobile viewport tracking, auto-minimize transitions, mobile body scroll locking
 * with visualViewport syncing, capture-phase Escape handling, and outside-click dismissal.
 */
export function useQuickGenViewportAndDismiss({
  containerRef,
  isMinimized,
  setIsMinimized,
  isInspectorOpen,
  hasPrefillPayload,
  hasDraft,
  mentionOpen,
  setMentionOpen,
  hashtagOpen,
  setHashtagOpen,
  showSettingsMenu,
  setShowSettingsMenu,
}: UseQuickGenViewportAndDismissParams): { isMobile: boolean } {
  const [isMobile, setIsMobile] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 767px)');
    const sync = () => setIsMobile(mq.matches);
    sync();
    mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);

  // Collapse automatically when switching onto a mobile viewport with no active draft
  const wasMobileRef = useRef(isMobile);
  useEffect(() => {
    if (!wasMobileRef.current && isMobile && !hasDraft) {
      setIsMinimized(true);
    }
    wasMobileRef.current = isMobile;
  }, [isMobile]);

  // Collapse automatically when the Image Inspector opens (unless triggered with a prefill)
  const wasInspectorOpenRef = useRef(isInspectorOpen);
  useEffect(() => {
    if (!wasInspectorOpenRef.current && isInspectorOpen && !hasPrefillPayload) {
      setIsMinimized(true);
      setMentionOpen(false);
      setHashtagOpen(false);
      setShowSettingsMenu(false);
    }
    wasInspectorOpenRef.current = isInspectorOpen;
  }, [isInspectorOpen, hasPrefillPayload]);

  // Lock background document scroll and track visualViewport on mobile while Quick Gen is open
  useEffect(() => {
    if (!isMobile || isMinimized) return;

    const scrollY = window.scrollY;
    const htmlStyle = document.documentElement.style;
    const bodyStyle = document.body.style;

    const prevHtmlOverflow = htmlStyle.overflow;
    const prevBodyOverflow = bodyStyle.overflow;
    const prevBodyPosition = bodyStyle.position;
    const prevBodyTop = bodyStyle.top;
    const prevBodyLeft = bodyStyle.left;
    const prevBodyRight = bodyStyle.right;
    const prevBodyWidth = bodyStyle.width;

    htmlStyle.overflow = 'hidden';
    bodyStyle.overflow = 'hidden';
    bodyStyle.position = 'fixed';
    bodyStyle.top = `-${scrollY}px`;
    bodyStyle.left = '0';
    bodyStyle.right = '0';
    bodyStyle.width = '100%';

    const syncVisualViewport = () => {
      const vv = window.visualViewport;
      if (!vv) {
        htmlStyle.setProperty('--quickgen-vv-top', '0px');
        htmlStyle.setProperty('--quickgen-vv-height', `${window.innerHeight}px`);
        return;
      }
      htmlStyle.setProperty('--quickgen-vv-top', `${Math.max(0, Math.round(vv.offsetTop))}px`);
      htmlStyle.setProperty('--quickgen-vv-height', `${Math.round(vv.height)}px`);
    };

    syncVisualViewport();
    const vv = window.visualViewport;
    vv?.addEventListener('resize', syncVisualViewport);
    vv?.addEventListener('scroll', syncVisualViewport);
    window.addEventListener('resize', syncVisualViewport);

    return () => {
      vv?.removeEventListener('resize', syncVisualViewport);
      vv?.removeEventListener('scroll', syncVisualViewport);
      window.removeEventListener('resize', syncVisualViewport);
      htmlStyle.removeProperty('--quickgen-vv-top');
      htmlStyle.removeProperty('--quickgen-vv-height');
      htmlStyle.overflow = prevHtmlOverflow;
      bodyStyle.overflow = prevBodyOverflow;
      bodyStyle.position = prevBodyPosition;
      bodyStyle.top = prevBodyTop;
      bodyStyle.left = prevBodyLeft;
      bodyStyle.right = prevBodyRight;
      bodyStyle.width = prevBodyWidth;
      window.scrollTo(0, scrollY);
    };
  }, [isMobile, isMinimized]);

  // Close popovers / Quick Gen on Escape without dismissing the underlying Image Inspector
  useEffect(() => {
    if (isMinimized) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const target = e.target as HTMLElement | null;
      const insideQuickGen = Boolean(target?.closest('[data-quickgen-root="true"]'));
      if (!insideQuickGen && !(isMobile && !isMinimized)) return;

      if (hashtagOpen) {
        e.preventDefault();
        e.stopPropagation();
        setHashtagOpen(false);
      } else if (mentionOpen) {
        e.preventDefault();
        e.stopPropagation();
        setMentionOpen(false);
      } else if (showSettingsMenu) {
        e.preventDefault();
        e.stopPropagation();
        setShowSettingsMenu(false);
      } else if (isMobile || isInspectorOpen) {
        e.preventDefault();
        e.stopPropagation();
        setIsMinimized(true);
      }
    };
    window.addEventListener('keydown', handleEsc, true);
    return () => window.removeEventListener('keydown', handleEsc, true);
  }, [isInspectorOpen, isMobile, hashtagOpen, mentionOpen, isMinimized, showSettingsMenu]);

  // Close popovers when clicking outside the Quick Gen container
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setMentionOpen(false);
        setHashtagOpen(false);
        setShowSettingsMenu(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  return { isMobile };
}
