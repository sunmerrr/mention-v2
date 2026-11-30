import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

const storageKey = 'mention-scroll';
/** Lists fill in after their data arrives, so a restore keeps trying this long. */
const restoreWindowMs = 3000;

function readPositions(): Record<string, number> {
  try {
    return JSON.parse(sessionStorage.getItem(storageKey) ?? '{}') as Record<string, number>;
  } catch {
    return {};
  }
}
function savePosition(key: string, y: number) {
  try {
    const positions = readPositions();
    positions[key] = y;
    const keys = Object.keys(positions);
    for (const old of keys.slice(0, Math.max(0, keys.length - 100))) delete positions[old];
    sessionStorage.setItem(storageKey, JSON.stringify(positions));
  } catch {
    // Storage can be unavailable (private mode); scrolling still works, it just isn't remembered.
  }
}

/**
 * Brings a list back to where it was when the reader returns to it with the back button or a
 * "back to list" control, and starts a newly opened page at the top.
 */
export function ScrollMemory() {
  const location = useLocation(),
    type = useNavigationType(),
    lastPath = useRef(location.pathname),
    // The first entry of every tab is keyed "default", so the address keeps those apart.
    entry = `${location.key}:${location.pathname}${location.search}`;
  useEffect(() => {
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  }, []);
  useEffect(() => {
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => savePosition(entry, window.scrollY));
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', onScroll);
    };
  }, [entry]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per history entry; the pathname, hash and type belong to that entry.
  useLayoutEffect(() => {
    const moved = lastPath.current !== location.pathname;
    lastPath.current = location.pathname;
    if (location.hash) return;
    if (type !== 'POP') {
      // Filters and paging change only the query string and keep the reader where they are.
      if (moved) window.scrollTo(0, 0);
      return;
    }
    const target = readPositions()[entry] ?? 0;
    const until = Date.now() + restoreWindowMs;
    let frame = 0;
    const stop = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('wheel', stop);
      window.removeEventListener('touchstart', stop);
      window.removeEventListener('keydown', stop);
    };
    const attempt = () => {
      window.scrollTo(0, target);
      if (Math.abs(window.scrollY - target) < 2 || Date.now() > until) return stop();
      frame = requestAnimationFrame(attempt);
    };
    // The reader scrolling on their own wins over the restore.
    window.addEventListener('wheel', stop, { passive: true });
    window.addEventListener('touchstart', stop, { passive: true });
    window.addEventListener('keydown', stop);
    attempt();
    return stop;
  }, [entry]);
  return null;
}
