import { z } from 'zod';
import { declareEventType } from '../core/events.js';
import { permissionName } from '../core/shareRules.js';

// App keys made and removed. The name and what the key may do; never the key or its hash. Neither can be restored from
// History: a removed key is gone, and a new one is a new key. What a key does is logged as what it is (card.moved),
// under the key's name.
const payload = z.object({ name: z.string().min(1).max(64), permission: z.enum(['read', 'move']) });

export const KEY_CREATED = declareEventType({
  type: 'app_key.created',
  payload,
  line: (p) => ({ verb: 'created the app key', subject: p.name, detail: ` · ${permissionName(p.permission)}` }),
});

export const KEY_REMOVED = declareEventType({
  type: 'app_key.removed',
  payload,
  line: (p) => ({ verb: 'removed the app key', subject: p.name, detail: ' · it stopped working' }),
});
