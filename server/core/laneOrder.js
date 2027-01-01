import { laneName } from './cardRules.js';

/**
 * The order cards show in, lane by lane: the one rule, used by everything that shows or reports an order (the board,
 * the shared page, app keys, the MCP tools, every `index` and `position`). Plain JS with no Node imports: the client
 * imports this same file, so the two can't disagree.
 *
 *   Up Next, Now Playing   the order people put them in: the card's stored key (core/positions.js)
 *   Played                 a history: go-live date, newest first; the same date by title; cards with no date at the
 *                          bottom, by stored key
 *
 * Played's order is worked out, never stored: its cards keep their keys untouched. A card is anything with `title`,
 * `position`, `id` and a go-live date, as `goLive` (the API) or `go_live` (a database row).
 */
export const DATED_LANE = 'played';
export const isDated = (lane) => lane === DATED_LANE;

/** What the lane's header says about its order, or null. */
export const orderNote = (lane) => (isDated(lane) ? 'Newest first' : null);

/** Why a card can't be moved by hand inside a dated lane. */
export const fixedOrderMessage = `${laneName(DATED_LANE)} sorts by date, so cards can’t be reordered by hand.`;

const dateOf = (card) => card.goLive ?? card.go_live ?? null;

// Titles compare without case or accents, by plain character codes: a collator could differ between the server and a
// browser, and the two must always agree.
const titleKey = (title) => String(title).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const byKey = (a, b) => compare(a.position, b.position) || a.id - b.id;

function byDate(a, b) {
  const [da, db] = [dateOf(a), dateOf(b)];
  if (da === null || db === null) return (da === null) - (db === null) || byKey(a, b);
  // 'YYYY-MM-DD' compares as text.
  return compare(db, da) || compare(titleKey(a.title), titleKey(b.title)) || byKey(a, b);
}

/** The comparison for two cards in `lane`. */
export const orderOf = (lane) => (isDated(lane) ? byDate : byKey);

/** A lane's cards in the order they show, as a new list. */
export const sortLane = (lane, cards) => [...cards].sort(orderOf(lane));

/** How many of `cards` (itself aside) come before `card` in `lane`: its index there, 0 = top. */
export function indexIn(lane, card, cards) {
  const order = orderOf(lane);
  return cards.filter((c) => c.id !== card.id && order(c, card) < 0).length;
}

/** Where a card newly moved into `lane` lands when the lane decides: at its date's place, or last with no date. */
export const landingIndex = (lane, card, cards) => indexIn(lane, { ...card, position: '\uffff' }, cards);
