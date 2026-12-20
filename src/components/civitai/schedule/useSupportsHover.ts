import { useEffect, useState } from 'react';

/**
 * Tracks whether the active input device supports fine-pointer hover interactions
 * so calendar tooltips only bind hover previews on mouse/trackpad devices.
 */
export function useSupportsHover(): boolean {
  const [canHover, setCanHover] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(hover: hover) and (pointer: fine)');
    const sync = () => setCanHover(mq.matches);
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, []);

  return canHover;
}
