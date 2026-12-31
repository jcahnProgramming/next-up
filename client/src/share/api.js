import { read as readBoard, request } from '../boards/api.js';
import { readDisplayName } from '../prefs/displayName.js';

/**
 * The share link and app keys (server/share/routes.js, server/keys/routes.js), and the shared page's own answer
 * (server/share/public.js). Every call resolves to one plain result, never throws:
 *
 *   { kind: 'ok', share: { on, token, title }, deleting }    the board's share link
 *   { kind: 'ok', keys, limit } | { kind: 'ok', key, secret } its app keys; a new one with the only sight of it
 *   { kind: 'ok', view: { title, lanes } }                   a shared page
 *   { kind: 'gone' }                                         a share link that doesn't work, for whatever reason
 *   { kind: 'refused', error }                               the server said no, in its own words
 *   anything boards/api.js gives                             locked · free · deleting · invalid · limited · error
 */
async function call(path, opts) {
  const r = await request(path, opts);
  if (r.failed) return { kind: 'error', offline: r.offline, timedOut: Boolean(r.timedOut) };
  const { status, data } = r;
  if (status === 200 || status === 201) {
    if (data?.share) return { kind: 'ok', share: data.share, deleting: Boolean(data.deleting) };
    if (data?.secret) return { kind: 'ok', key: data.key, secret: data.secret };
    if (Array.isArray(data?.keys)) return { kind: 'ok', keys: data.keys, limit: data.limit };
    if (Array.isArray(data?.lanes)) return { kind: 'ok', view: data };
  }
  if (data?.code === 'link_gone') return { kind: 'gone' };
  if (data?.code === 'not_shared' || data?.code === 'key_limit') return { kind: 'refused', error: data.error };
  return readBoard(status, data);
}

const change = (method, path, body = {}) => call(path, { method, body: { ...body, actor: readDisplayName() ?? undefined } });
const share = (code) => `/api/boards/${code}/share`;
const keys = (code) => `/api/boards/${code}/keys`;

export const loadShare = (code) => call(share(code));
/** Makes the link, or answers the one there already is. */
export const createShare = (code) => change('POST', share(code));
export const replaceShare = (code) => change('POST', `${share(code)}/new`);
export const titleShare = (code, title) => change('PATCH', share(code), { title });
export const stopShare = (code) => change('DELETE', share(code));

export const loadKeys = (code) => call(keys(code));
export const createKey = (code, name, permission) => change('POST', keys(code), { name, permission });
export const removeKey = (code, id) => change('DELETE', `${keys(code)}/${id}`);

export const loadShared = (token) => call(`/api/shared/${encodeURIComponent(token)}`);
export const sharedLiveUrl = (token) => `/api/shared/${encodeURIComponent(token)}/live`;

/** What to say when a change here didn't happen. */
export function whyNot(r) {
  if (r.kind === 'error') return `${r.offline ? 'You’re offline.' : 'Couldn’t reach Next Up.'} Nothing has changed; try again.`;
  if (r.kind === 'deleting') return 'This board is being deleted. Restore it to make changes.';
  return r.error ?? 'That didn’t work. Reload the page to see the board as it is now.';
}
