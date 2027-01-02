import { useEffect, useState } from 'react';

export const DOCK_WIDE_BREAKPOINT = 1200;

export function isWideDockWidth(
  width: number,
  breakpoint: number = DOCK_WIDE_BREAKPOINT,
): boolean {
  return Number.isFinite(width) && width >= breakpoint;
}

export function useIsWideViewport(breakpoint: number = DOCK_WIDE_BREAKPOINT): boolean {
  const [isWide, setIsWide] = useState<boolean>(() =>
    typeof window === 'undefined' ? true : isWideDockWidth(window.innerWidth, breakpoint),
  );

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const sync = () => {
      setIsWide(isWideDockWidth(window.innerWidth, breakpoint));
    };
    sync();

    if (typeof window.matchMedia === 'function') {
      const mql = window.matchMedia(`(min-width: ${breakpoint}px)`);
      const onChange = (event: MediaQueryListEvent) => {
        setIsWide(event.matches);
      };
      if (typeof mql.addEventListener === 'function') {
        mql.addEventListener('change', onChange);
        return () => mql.removeEventListener('change', onChange);
      }
      if (typeof mql.addListener === 'function') {
        mql.addListener(onChange);
        return () => mql.removeListener(onChange);
      }
    }

    window.addEventListener('resize', sync);
    return () => window.removeEventListener('resize', sync);
  }, [breakpoint]);

  return isWide;
}
