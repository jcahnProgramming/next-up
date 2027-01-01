import { appendEvent } from '../core/events.js';
import { isDated } from '../core/laneOrder.js';
import { CARD_MOVED } from './events.js';
import { editableOf, placeOf, stateOf } from './store.js';

/**
 * Moves a card: the one way a card changes place on its own, whoever asks (a drag or the keyboard through
 * cards/routes.js, an app key through keys/api.js), so each is placed, logged and restorable in exactly the same way.
 * Call it inside a write transaction. `store` is cardStore(db).
 *
 * `index` is where the card goes among the lane's OTHER live cards (0 = top; past the end is the bottom); `afterId`,
 * when it names a live card in that lane, wins over it (the card the mover saw just above the gap: it keeps their
 * intent if the lane changed under them). Null afterId means the top. Putting a card back in its own place changes and
 * logs nothing.
 *
 * Played keeps itself in date order (core/laneOrder.js): `index` and `afterId` don't count there. A card moved in goes
 * to its date's place, and one already there stays where it is.
 *
 *   → { gone: true } | { card, moved, rebalanced? }
 */
export function moveCard(db, { q, bottomOf, placeBetween }, { boardId, id, lane, index: wanted, afterId, actor }) {
  const card = q.byId(boardId, id);
  if (!card || card.deleted_at) return { gone: true };
  if (isDated(lane) && card.lane === lane) return { card, moved: false };
  const others = q.laneRows(boardId, lane).filter((r) => r.id !== id);
  let index = Math.min(wanted, others.length);
  if (afterId === null) index = 0;
  else if (afterId !== undefined) {
    const at = others.findIndex((r) => r.id === afterId);
    if (at !== -1) index = at + 1;
  }
  const from = q.indexOf(card);
  if (card.lane === lane && from === index) return { card, moved: false };

  const before = placeOf(stateOf(card, from));
  const place = isDated(lane) ? bottomOf(boardId, lane) : placeBetween(boardId, lane, others, index);
  q.update(boardId, id, { ...editableOf(card), lane, position: place.position });
  const saved = q.byId(boardId, id);
  appendEvent(db, { boardId, type: CARD_MOVED, actor, payload: { cardId: id, before, after: placeOf(stateOf(saved, q.indexOf(saved))) } });
  return { card: saved, moved: true, rebalanced: place.rebalanced };
}
