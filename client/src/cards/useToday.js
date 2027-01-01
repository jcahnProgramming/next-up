import { useSyncExternalStore } from 'react';
import { msToMidnight, todayString } from './dates.js';

/**
 * The viewer's calendar day ('YYYY-MM-DD'), kept right on a page left open: when midnight passes (or the page wakes
 * after it), whatever reads it renders again, so last year's games gain their year on 1 January. One timer for all.
 */
const listeners = new Set();
let today = todayString();
let timer = null;

function check() {
  clearTimeout(timer);
  timer = listeners.size ? setTimeout(check, msToMidnight() + 50) : null;
  const now = todayString();
  if (now === today) return;
  today = now;
  for (const fn of listeners) fn();
}

function subscribe(fn) {
  listeners.add(fn);
  if (listeners.size === 1) {
    document.addEventListener('visibilitychange', check);
    check();
  }
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0) {
      document.removeEventListener('visibilitychange', check);
      clearTimeout(timer);
    }
  };
}

export const useToday = () => useSyncExternalStore(subscribe, () => today);
