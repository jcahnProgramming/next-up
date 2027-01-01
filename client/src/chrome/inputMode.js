/**
 * Whether the person is getting around with the keyboard, as `data-keyboard` on <html>.
 *
 * A page moves focus to its heading when it opens (chrome/scrollMemory.js), for screen readers. Browsers count focus
 * moved by script as :focus-visible when nothing has been clicked yet, so a page opened from a link showed a bright
 * outline round its title. theme/base.css hides a heading's outline unless this is set.
 *
 * Keys typed into a field don't count (typing a code on a phone isn't getting around by keyboard), except Tab.
 */
export function watchInputMode(win = window) {
  const root = win.document.documentElement;
  win.addEventListener(
    'keydown',
    (e) => {
      if (isNavigating(e)) root.setAttribute('data-keyboard', '');
    },
    true,
  );
  win.addEventListener('pointerdown', () => root.removeAttribute('data-keyboard'), true);
}

export function isNavigating({ key, target, ctrlKey, metaKey, altKey }) {
  if (key === 'Tab') return true;
  if (ctrlKey || metaKey || altKey || ['Shift', 'Control', 'Alt', 'Meta'].includes(key)) return false;
  return !target?.matches?.('input, textarea, [contenteditable]');
}
