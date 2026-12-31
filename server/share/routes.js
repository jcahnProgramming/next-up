import express from 'express';
import { appendEvent } from '../core/events.js';
import { checkShareTitle } from '../core/shareRules.js';
import { SHARE_CREATED, SHARE_REPLACED, SHARE_TITLE_CHANGED, SHARE_TURNED_OFF } from './events.js';
import { shareLinks } from './links.js';

/**
 * /api/boards/:code/share: a board's share link, for people who can edit it. Mounted by boards/routes.js AFTER
 * requireAccess and pausedWhileDeleting. What the link shows is share/public.js.
 *
 *   GET    /       { share: { on, token, title }, deleting? }   token null while sharing is off; deleting: true while the
 *                  board is being deleted (its link doesn't work until someone restores it)
 *   POST   /       turn it on { actor? }: makes a link, or answers the one there is (pressing Share twice is harmless)
 *   POST   /new    replace the link { actor? }: the old one stops at once. 409 not_shared while it's off
 *   PATCH  /       { title, actor? }: the shared page's title, null or '' for none. 409 not_shared while it's off
 *   DELETE /       turn it off { actor? }: turning it on again makes a new link
 *
 * Every change is logged (share/events.js), without the token.
 */
export function createShareRouter({ db }) {
  const router = express.Router({ mergeParams: true });
  const links = shareLinks(db);
  const answer = (req, res, status = 200) =>
    res.status(status).json({ share: links.describe(req.board.id), ...(req.board.deleted_at ? { deleting: true } : {}) });
  // Runs fn in one write transaction: the change and its event, or neither.
  const write = (fn) => db().transaction(fn).immediate();
  const log = (req, type, payload) => appendEvent(db(), { boardId: req.board.id, type, actor: req.body?.actor, payload });
  const notShared = (res) => res.status(409).json({ error: 'Sharing is off for this board.', code: 'not_shared' });

  router.get('/', (req, res) => answer(req, res));

  router.post('/', (req, res) => {
    const made = write(() => {
      if (links.isOn(req.board.id)) return false;
      links.issue(req.board.id);
      log(req, SHARE_CREATED);
      return true;
    });
    answer(req, res, made ? 201 : 200);
  });

  router.post('/new', (req, res) => {
    const made = write(() => {
      if (!links.isOn(req.board.id)) return false;
      links.issue(req.board.id);
      log(req, SHARE_REPLACED);
      return true;
    });
    return made ? answer(req, res, 201) : notShared(res);
  });

  router.patch('/', (req, res) => {
    const title = checkShareTitle(req.body?.title, req.board.code);
    if (!title.ok) return res.status(400).json({ error: title.error, field: 'title' });
    const ok = write(() => {
      const before = links.describe(req.board.id);
      if (!before.on) return false;
      if (before.title === title.title) return true;
      links.setTitle(req.board.id, title.title);
      log(req, SHARE_TITLE_CHANGED, { before: before.title, after: title.title });
      return true;
    });
    return ok ? answer(req, res) : notShared(res);
  });

  router.delete('/', (req, res) => {
    write(() => {
      if (!links.isOn(req.board.id)) return;
      links.turnOff(req.board.id);
      log(req, SHARE_TURNED_OFF);
    });
    answer(req, res);
  });

  return router;
}
