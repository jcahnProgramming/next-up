import express from 'express';
import { isExpired } from '../boards/retire.js';
import { moveCard } from '../cards/move.js';
import { cardStore } from '../cards/store.js';
import { MAX_CARDS, checkLane } from '../core/cardRules.js';
import { liveWrites } from '../live/routes.js';
import { keyView } from '../share/view.js';
import { keyStore } from './store.js';

/**
 * /api/app: Next Up for other apps, with an app key (`Authorization: Bearer nuk_…`; Settings makes them). The key
 * alone decides the board: no address here has a board code in it, and no answer names the board.
 *
 *   GET  /board             the board: keyView (share/view.js), the shared page's fields plus each card's id and position
 *   POST /cards/:id/move    { lane, position, requestId? } → { moved, repeated, card }     "Read and move cards" keys only
 *                           position: 1 is the top of the lane; past the end is the bottom.
 *                           Played keeps itself in date order, newest first, so there the position isn't used: the card
 *                           goes to its date's place (the answer says where), and one already there doesn't move
 *
 * A move goes through the same code as a drag (cards/move.js): logged as card.moved under the key's name, restorable.
 * With a requestId (1–64 letters, digits and . _ : -), sending the same move again never moves the card again: it
 * answers { moved: false, repeated: true } with the card as it is now (null if it has been deleted since). The same id
 * on a different move is refused. A refused move doesn't use its id up.
 *
 * 401 bad_key for any key that doesn't work, whatever the reason · 403 read_only · 404 card_gone · 409 board_deleting ·
 * 409 request_id_reused · 429 too_many_keys (keys that don't work, per network; past it no key is even looked at) ·
 * 429 too_many_requests (per key). No CORS headers, so no web page elsewhere can use a key; no cookie is read or set.
 */
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,64}$/;

export function createAppRouter({ db, limits, networkOf, live, now }) {
  const router = express.Router();
  const keys = keyStore(db);
  const cards = cardStore(db);

  router.use(function requireKey(req, res, next) {
    const network = networkOf(req);
    const room = limits.badKeys.check(network);
    if (!room.ok) return tooMany(res, room.retryAfterMs, 'too_many_keys', 'Too many keys that don’t work from your network. Try again soon.');
    const sent = /^Bearer +(\S+) *$/i.exec(req.headers.authorization ?? '')?.[1];
    const key = sent ? keys.find(sent) : null;
    // A board past its 24 hours of deleting is gone, whether or not the sweep has reached it.
    if (!key || isExpired(key, now())) {
      limits.badKeys.take(network);
      res.set('WWW-Authenticate', 'Bearer realm="next-up"');
      return res.status(401).json({ error: 'That key doesn’t work.', code: 'bad_key' });
    }
    if (!limits.keyRequests.take(key.id)) {
      return tooMany(res, limits.keyRequests.check(key.id).retryAfterMs, 'too_many_requests', 'This key is asking too often. Try again soon.');
    }
    keys.touch(key, now());
    req.key = key;
    req.board = { id: key.board_id };
    next();
  });

  router.use(function readKeysOnlyRead(req, res, next) {
    if (req.method === 'GET' || req.method === 'HEAD' || req.key.permission === 'move') return next();
    res.status(403).json({ error: 'This key can only read.', code: 'read_only' });
  });
  router.use(liveWrites({ hub: live }));

  router.get('/board', (req, res) => res.json(keyView(db(), req.key.board_id)));

  router.post('/cards/:id/move', (req, res) => {
    const { lane: rawLane, position, requestId } = req.body ?? {};
    const lane = checkLane(rawLane);
    if (!lane.ok) return invalid(res, 'lane', 'lane is up_next, now_playing or played.');
    if (!Number.isSafeInteger(position) || position < 1 || position > MAX_CARDS) {
      return invalid(res, 'position', `position is a whole number from 1 (the top) to ${MAX_CARDS}.`);
    }
    if (requestId !== undefined && !(typeof requestId === 'string' && REQUEST_ID.test(requestId))) {
      return invalid(res, 'requestId', 'requestId is 1 to 64 letters, digits, dots, colons, hyphens or underscores.');
    }
    const cardId = /^[1-9]\d{0,14}$/.test(req.params.id) ? Number(req.params.id) : 0;
    const { id: keyId, board_id: boardId, name } = req.key;
    const asked = { cardId, lane: lane.lane, position };

    const outcome = db().transaction(() => {
      const before = requestId === undefined ? null : keys.request(keyId, requestId);
      if (before) {
        const same = before.card_id === cardId && before.lane === asked.lane && before.position === position;
        return same ? { repeated: true, moved: false } : { reused: true };
      }
      if (req.key.deleted_at) return { deleting: true };
      const r = moveCard(db(), cards, { boardId, id: cardId, lane: asked.lane, index: position - 1, actor: name });
      if (r.gone) return r;
      // Remembered even when the card was already there: a retry after someone moves it on must not pull it back.
      if (requestId !== undefined) keys.remember(keyId, requestId, asked);
      return { repeated: false, moved: r.moved };
    }).immediate();

    if (outcome.reused) return res.status(409).json({ error: 'That requestId was used for a different move.', code: 'request_id_reused' });
    if (outcome.deleting) return res.status(409).json({ error: 'This board is being deleted, so nothing on it can change.', code: 'board_deleting' });
    if (outcome.gone) return res.status(404).json({ error: 'There’s no such card on this board.', code: 'card_gone' });
    res.json({ ...outcome, card: cardNow(boardId, cardId) });
  });

  router.use((req, res) => res.status(404).json({ error: 'Not found' }));

  // The card as keyView has it, with the lane it's in.
  function cardNow(boardId, id) {
    for (const lane of keyView(db(), boardId).lanes) {
      const card = lane.cards.find((c) => c.id === id);
      if (card) return { ...card, lane: lane.id };
    }
    return null;
  }

  return router;
}

function invalid(res, field, error) {
  return res.status(400).json({ error, field });
}

function tooMany(res, ms, code, error) {
  const retryAfter = Math.ceil(ms / 1000);
  res.set('Retry-After', String(retryAfter));
  return res.status(429).json({ error, code, retryAfter });
}
