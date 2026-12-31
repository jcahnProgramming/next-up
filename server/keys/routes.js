import express from 'express';
import { appendEvent } from '../core/events.js';
import { MAX_KEYS, checkKeyName, checkPermission } from '../core/shareRules.js';
import { KEY_CREATED, KEY_REMOVED } from './events.js';
import { keyBody, keyStore, newKey } from './store.js';

/**
 * /api/boards/:code/keys: a board's app keys, for people who can edit it. Mounted by boards/routes.js AFTER
 * requireAccess and pausedWhileDeleting. What a key can do is keys/api.js.
 *
 *   GET    /       { keys: [{ id, name, permission, createdAt, lastUsedAt }], limit }
 *   POST   /       { name, permission: 'read' | 'move', actor? } → 201 { key, secret }   the only time it's ever sent
 *   DELETE /:id    { actor? } → { keys, limit }: it stops working at once
 *
 * Both changes are logged (keys/events.js), without the key.
 */
export function createKeysRouter({ db, now }) {
  const router = express.Router({ mergeParams: true });
  const store = keyStore(db);
  const list = (req) => ({ keys: store.list(req.board.id).map(keyBody), limit: MAX_KEYS });

  router.get('/', (req, res) => res.json(list(req)));

  router.post('/', (req, res) => {
    const body = req.body ?? {};
    const name = checkKeyName(body.name);
    if (!name.ok) return res.status(400).json({ error: name.error, field: 'name' });
    const permission = checkPermission(body.permission);
    if (!permission.ok) return res.status(400).json({ error: permission.error, field: 'permission' });
    const boardId = req.board.id;
    const secret = newKey();
    const outcome = db().transaction(() => {
      const keys = store.list(boardId);
      if (keys.length >= MAX_KEYS) return 'full';
      // History names a key by its name, so two alike would be one app to anyone reading it.
      if (keys.some((k) => k.name.toLowerCase() === name.name.toLowerCase())) return 'taken';
      const made = { name: name.name, permission: permission.permission };
      const id = store.insert(boardId, { ...made, key: secret }, now());
      appendEvent(db(), { boardId, type: KEY_CREATED, actor: body.actor, payload: made });
      return store.byId(boardId, id);
    }).immediate();
    if (outcome === 'full') {
      return res.status(409).json({ error: `This board has ${MAX_KEYS} app keys, the most it can have. Remove one to make another.`, code: 'key_limit' });
    }
    if (outcome === 'taken') return res.status(400).json({ error: 'This board already has a key with that name.', field: 'name' });
    res.status(201).json({ key: keyBody(outcome), secret });
  });

  router.delete('/:id', (req, res) => {
    const id = /^\d{1,15}$/.test(req.params.id) ? Number(req.params.id) : 0;
    db().transaction(() => {
      const key = store.byId(req.board.id, id);
      if (!key) return; // someone else removed it first: the list says so
      store.remove(req.board.id, id);
      appendEvent(db(), { boardId: req.board.id, type: KEY_REMOVED, actor: req.body?.actor, payload: { name: key.name, permission: key.permission } });
    }).immediate();
    res.json(list(req));
  });

  return router;
}
