import express from 'express';
import { checkGoLive, checkServerInfo, dateParts } from '../core/cardDetail.js';
import { MAX_CARDS, cardLimitMessage, checkLane, checkLogo, checkTitle } from '../core/cardRules.js';
import { appendEvent, latestEventId } from '../core/events.js';
import { isKey } from '../core/positions.js';
import { createPlayersRouter } from '../players/routes.js';
import { CARD_CREATED, CARD_DELETED, CARD_DETAIL_EDITED, CARD_EDITED, CARD_MOVED } from './events.js';
import { moveCard } from './move.js';
import { cardBody, cardStore, detailOf, editableOf, placeOf, stateOf, wholeStateOf } from './store.js';

/**
 * /api/boards/:code/cards. Mounted by boards/routes.js AFTER requireAccess, so a password board without access never
 * reaches here: every method and path answers only { status: 'locked', code }.
 *
 *   GET    /             a page of the board's live cards, as they show (core/laneOrder.js): { cards, next, limit, head }   ?limit=&after=
 *                        head: the board's newest event id as of this read, where its live stream picks up
 *   POST   /             add { title, logo?, lane, goLive?, serverInfo?, actor? } to the bottom of the lane (Played: its date's place) → 201 { card }
 *   PATCH  /:id          edit { version, title?, logo?, lane?, goLive?, serverInfo?, actor? } → { card }; a new lane
 *                        puts it at the bottom (Played: its date's place)
 *   POST   /:id/move     place it { lane, index, afterId?, actor? } → { card, moved }; Played keeps date order, whatever
 *                        index says
 *   DELETE /:id          tombstone { version, actor? } → { card } (the card as it was)
 *   …      /:id/players  its sign-ups (players/routes.js)
 *
 * goLive is a calendar date 'YYYY-MM-DD' or null; serverInfo is plain text, '' when not set (core/cardDetail.js).
 * A card says how many players are signed up (playerCount); the list itself comes from /:id/players.
 *
 * Every change writes its event (cards/events.js) in the same transaction. Edits and deletes name the version they
 * started from; if someone else changed the card since, the answer is 409 { code: 'conflict', card } with the latest.
 * A move names no version: if two people move the same card at once, the later one wins and both are logged.
 *
 * A placement writes only the card it places, unless the lane's keys hit their length cap: then that one lane is
 * rebalanced first and the answer carries `rebalanced: true` (other cards' keys changed; reload the board).
 */
export function createCardsRouter({ db }) {
  const router = express.Router({ mergeParams: true });
  const store = cardStore(db);
  const { q, bottomOf } = store;

  router.get('/', (req, res) => {
    const limit = Math.min(Math.max(1, Number.parseInt(req.query.limit, 10) || MAX_CARDS), MAX_CARDS);
    const after = parseCursor(req.query.after);
    if (after === false) return res.status(400).json({ error: 'That page cursor isn’t valid.', field: 'after' });
    // Read before the cards: a change after it is replayed by the stream (applying one twice is harmless); none
    // can fall between the two reads, which run in one synchronous handler on the one connection.
    const head = latestEventId(db(), req.board.id);
    const rows = q.page(req.board.id, after, limit + 1);
    const page = rows.slice(0, limit);
    const last = page[page.length - 1];
    res.json({
      cards: page.map(cardBody),
      next: rows.length > limit ? cursorOf(last) : null,
      limit: MAX_CARDS,
      head,
    });
  });

  router.post('/', (req, res) => {
    const body = req.body ?? {};
    const title = checkTitle(body.title);
    if (!title.ok) return invalid(res, 'title', title.error);
    const logo = checkLogo(body.logo);
    if (!logo.ok) return invalid(res, 'logo', logo.error);
    const lane = checkLane(body.lane);
    if (!lane.ok) return invalid(res, 'lane', lane.error);
    const goLive = checkGoLive(body.goLive);
    if (!goLive.ok) return invalid(res, 'goLive', goLive.error);
    const serverInfo = checkServerInfo(body.serverInfo);
    if (!serverInfo.ok) return invalid(res, 'serverInfo', serverInfo.error);
    const boardId = req.board.id;

    const outcome = db().transaction(() => {
      if (q.liveCount(boardId) >= MAX_CARDS) return 'full';
      const place = bottomOf(boardId, lane.lane);
      const id = q.insert(boardId, {
        lane: lane.lane,
        position: place.position,
        title: title.title,
        logo: logo.logo,
        goLive: goLive.goLive,
        serverInfo: serverInfo.serverInfo,
      });
      const card = q.byId(boardId, id);
      appendEvent(db(), { boardId, type: CARD_CREATED, actor: body.actor, payload: { cardId: id, card: wholeStateOf(card, q.indexOf(card)) } });
      return { card, rebalanced: place.rebalanced };
    }).immediate();
    if (outcome === 'full') return cardLimit(res);
    res.status(201).json(withRebalanced({ card: cardBody(outcome.card) }, outcome.rebalanced));
  });

  router.patch('/:id', (req, res) => {
    const body = req.body ?? {};
    const id = cardIdOf(req, res);
    if (id === null) return undefined;
    const version = versionOf(body, res);
    if (version === null) return undefined;
    const changes = {};
    if (body.title !== undefined) {
      const title = checkTitle(body.title);
      if (!title.ok) return invalid(res, 'title', title.error);
      changes.title = title.title;
    }
    if (body.logo !== undefined) {
      const logo = checkLogo(body.logo);
      if (!logo.ok) return invalid(res, 'logo', logo.error);
      changes.logo = logo.logo;
    }
    if (body.lane !== undefined) {
      const lane = checkLane(body.lane);
      if (!lane.ok) return invalid(res, 'lane', lane.error);
      changes.lane = lane.lane;
    }
    if (body.goLive !== undefined) {
      const goLive = checkGoLive(body.goLive);
      if (!goLive.ok) return invalid(res, 'goLive', goLive.error);
      changes.goLive = goLive.goLive;
    }
    if (body.serverInfo !== undefined) {
      const serverInfo = checkServerInfo(body.serverInfo);
      if (!serverInfo.ok) return invalid(res, 'serverInfo', serverInfo.error);
      changes.serverInfo = serverInfo.serverInfo;
    }
    const boardId = req.board.id;

    const outcome = db().transaction(() => {
      const card = q.byId(boardId, id);
      if (!card || card.deleted_at) return { gone: true };
      if (card.version !== version) return { conflict: card };
      const next = { ...editableOf(card), ...changes };
      const edited = next.title !== card.title || next.logo !== card.logo;
      const detailed = next.goLive !== card.go_live || next.serverInfo !== card.server_info;
      const moved = next.lane !== card.lane;
      if (!edited && !detailed && !moved) return { card };
      const before = stateOf(card, q.indexOf(card));
      let place = null;
      if (moved) {
        place = bottomOf(boardId, next.lane);
        next.position = place.position;
      }
      q.update(boardId, id, next);
      const saved = q.byId(boardId, id);
      // The name or logo is an edit, the go-live date and server info a detail edit, and the lane a move, each
      // logged as itself (cards/events.js). In Played a new name can change its place among the same date's cards.
      const index = q.indexOf(saved);
      if (edited) {
        const after = { ...before, index: moved ? before.index : index, title: saved.title, logo: saved.logo };
        appendEvent(db(), { boardId, type: CARD_EDITED, actor: body.actor, payload: { cardId: id, before, after } });
      }
      if (detailed) {
        appendEvent(db(), {
          boardId,
          type: CARD_DETAIL_EDITED,
          actor: body.actor,
          payload: { cardId: id, before: detailOf(card), after: detailOf(saved) },
        });
      }
      if (moved) {
        appendEvent(db(), {
          boardId,
          type: CARD_MOVED,
          actor: body.actor,
          payload: { cardId: id, before: placeOf(before), after: placeOf(stateOf(saved, index)) },
        });
      }
      return { card: saved, rebalanced: place?.rebalanced ?? false };
    }).immediate();
    if (outcome.gone) return gone(res);
    if (outcome.conflict) return conflict(res, outcome.conflict);
    res.json(withRebalanced({ card: cardBody(outcome.card) }, outcome.rebalanced));
  });

  // Drag and drop, and keyboard moves (cards/move.js).
  router.post('/:id/move', (req, res) => {
    const body = req.body ?? {};
    const id = cardIdOf(req, res);
    if (id === null) return undefined;
    const lane = checkLane(body.lane);
    if (!lane.ok) return invalid(res, 'lane', lane.error);
    if (!Number.isSafeInteger(body.index) || body.index < 0 || body.index > MAX_CARDS) {
      return invalid(res, 'index', 'Reload the board and try again.');
    }
    const afterId = body.afterId;
    if (afterId !== undefined && afterId !== null && !(Number.isSafeInteger(afterId) && afterId > 0)) {
      return invalid(res, 'afterId', 'Reload the board and try again.');
    }
    const boardId = req.board.id;

    const outcome = db()
      .transaction(() => moveCard(db(), store, { boardId, id, lane: lane.lane, index: body.index, afterId, actor: body.actor }))
      .immediate();
    if (outcome.gone) return gone(res);
    res.json(withRebalanced({ card: cardBody(outcome.card), moved: outcome.moved }, outcome.rebalanced));
  });

  router.delete('/:id', (req, res) => {
    const body = req.body ?? {};
    const id = cardIdOf(req, res);
    if (id === null) return undefined;
    const version = versionOf(body, res);
    if (version === null) return undefined;
    const boardId = req.board.id;

    const outcome = db().transaction(() => {
      const card = q.byId(boardId, id);
      if (!card || card.deleted_at) return { gone: true };
      if (card.version !== version) return { conflict: card };
      const state = wholeStateOf(card, q.indexOf(card));
      q.tombstone(boardId, id);
      appendEvent(db(), { boardId, type: CARD_DELETED, actor: body.actor, payload: { cardId: id, card: state } });
      return { card };
    }).immediate();
    if (outcome.gone) return gone(res);
    if (outcome.conflict) return conflict(res, outcome.conflict);
    res.json({ card: cardBody(outcome.card) });
  });

  router.use('/:id/players', createPlayersRouter({ db }));

  return router;
}

const withRebalanced = (body, rebalanced) => (rebalanced ? { ...body, rebalanced: true } : body);

function cardIdOf(req, res) {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1 || String(id) !== req.params.id) {
    res.status(404).json({ error: 'There’s no such card on this board.', code: 'card_gone' });
    return null;
  }
  return id;
}

function versionOf(body, res) {
  const v = body.version;
  if (!Number.isSafeInteger(v) || v < 1) {
    invalid(res, 'version', 'Reload the board and try again.');
    return null;
  }
  return v;
}

// A page's cursor is its last card's place as it was: what the order rule compares (core/laneOrder.js).
const cursorOf = (c) => Buffer.from(JSON.stringify([c.lane, c.position, c.id, c.go_live, c.title])).toString('base64url');

/** null (none sent), false (not a cursor), or the card it marks. */
function parseCursor(raw) {
  if (raw === undefined) return null;
  try {
    const [lane, position, id, goLive, title] = JSON.parse(Buffer.from(String(raw), 'base64url').toString());
    const ok =
      checkLane(lane).ok && isKey(position) && Number.isSafeInteger(id) && typeof title === 'string' && (goLive === null || dateParts(goLive) !== null);
    return ok ? { lane, position, id, go_live: goLive, title } : false;
  } catch {
    return false;
  }
}

function invalid(res, field, error) {
  return res.status(400).json({ error, field });
}
function cardLimit(res) {
  return res.status(409).json({ error: cardLimitMessage, code: 'card_limit' });
}
function gone(res) {
  return res.status(404).json({ error: 'That card has been deleted.', code: 'card_gone' });
}
function conflict(res, row) {
  return res.status(409).json({ error: 'Someone else changed this card first.', code: 'conflict', card: cardBody(row) });
}
