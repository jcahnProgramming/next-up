import { z } from 'zod';
import { declareEventType } from '../core/events.js';

// The share link's changes. Never the token, its hash or its version. None can be restored from History: a link that
// was replaced or turned off is gone for good.
const nothing = z.object({});

export const SHARE_CREATED = declareEventType({
  type: 'share.created',
  payload: nothing,
  line: () => ({ verb: 'created a share link', subject: '', detail: ' · view only' }),
});

export const SHARE_REPLACED = declareEventType({
  type: 'share.replaced',
  payload: nothing,
  line: () => ({ verb: 'made a new share link', subject: '', detail: ' · the old one stopped working' }),
});

export const SHARE_TURNED_OFF = declareEventType({
  type: 'share.turned_off',
  payload: nothing,
  line: () => ({ verb: 'turned off sharing', subject: '', detail: ' · the share link stopped working' }),
});

const title = z.string().min(1).max(120).nullable();
export const SHARE_TITLE_CHANGED = declareEventType({
  type: 'share.title_changed',
  payload: z.object({ before: title, after: title }),
  line: (p) =>
    p.after === null
      ? { verb: 'removed the shared page’s title', subject: '', detail: '' }
      : { verb: 'titled the shared page', subject: p.after, detail: '' },
});
