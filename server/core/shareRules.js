/**
 * Share links and app keys: the rules both sides enforce. Plain JS with no Node imports: the client imports this same
 * file (like core/codes.js), so Settings and the API can never disagree.
 */

/** What the shared page is called when nobody gave it a title. Never the board code: that is the key to the board. */
export const DEFAULT_SHARE_TITLE = 'Shared board';
export const SHARE_TITLE_MAX = 60;

/** The most app keys one board holds. */
export const MAX_KEYS = 5;
/** As long as a display name (core/events.js MAX_ACTOR): a key's moves are logged under its name. */
export const KEY_NAME_MAX = 32;
export const KEY_PERMISSIONS = Object.freeze([
  Object.freeze({ id: 'read', name: 'Read' }),
  Object.freeze({ id: 'move', name: 'Read and move cards' }),
]);
export const permissionName = (id) => KEY_PERMISSIONS.find((p) => p.id === id)?.name ?? null;

// eslint-disable-next-line no-control-regex
const clean = (value) => String(value ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * { ok: true, title } (null: no title) or { ok: false, error }. A title with the board's code in it is refused:
 * viewers would be handed the key to the board. "PNC raids" counts as pnc-raids.
 */
export function checkShareTitle(value, code) {
  if (value !== null && value !== undefined && typeof value !== 'string') return { ok: false, error: 'The title must be text.' };
  const title = clean(value);
  if (!title) return { ok: true, title: null };
  if ([...title].length > SHARE_TITLE_MAX) return { ok: false, error: `Keep the title to ${SHARE_TITLE_MAX} characters or fewer.` };
  const whole = new RegExp(`(^|[^a-z0-9])${code}($|[^a-z0-9])`);
  const lower = title.toLowerCase();
  if (whole.test(lower) || whole.test(lower.replace(/[\s_]+/g, '-'))) {
    return { ok: false, error: 'That has the board’s code in it, and the code is the key to the board. Choose another title.' };
  }
  return { ok: true, title };
}

export function checkKeyName(value) {
  if (typeof value !== 'string' || !clean(value)) return { ok: false, error: 'Type a name for the key.' };
  const name = clean(value);
  if ([...name].length > KEY_NAME_MAX) return { ok: false, error: `Keep the name to ${KEY_NAME_MAX} characters or fewer.` };
  return { ok: true, name };
}

export function checkPermission(value) {
  return permissionName(value) ? { ok: true, permission: value } : { ok: false, error: 'Choose Read, or Read and move cards.' };
}
