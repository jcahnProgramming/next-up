import { LANES, MAX_CARDS } from '../core/cardRules.js';
import { sortLane } from '../core/laneOrder.js';
import { DEFAULT_SHARE_TITLE } from '../core/shareRules.js';

/**
 * What a share link and an app key may say about a board. This is the list of what's allowed, built up field by field
 * from a query that reads nothing else: server info, player names, the board's code and its password are never even
 * read here. Never build either answer by taking a board's normal one (cards/store.js cardBody) and removing fields.
 *
 *   sharedView  { title, lanes: [{ id, name, cards: [{ title, logo, goLive, playerCount }] }] }
 *   keyView     the same, and each card also has { id, position } (position: 1 is the top of its lane)
 *
 * A card's order is its order in the list (core/laneOrder.js; the stored key it reads for that is never sent); a viewer
 * gets no card ids.
 */
const cardFields = (row) => ({ title: row.title, logo: row.logo, goLive: row.go_live, playerCount: row.player_count });

export const sharedView = (db, boardId) => viewOf(db, boardId, cardFields);
export const keyView = (db, boardId) => viewOf(db, boardId, (row, position) => ({ id: row.id, position, ...cardFields(row) }));

function viewOf(db, boardId, card) {
  const title = db.prepare('SELECT title FROM share_links WHERE board_id = ? LIMIT 1').pluck().get(boardId) ?? DEFAULT_SHARE_TITLE;
  const rows = db
    .prepare(
      `SELECT id, lane, position, title, logo, go_live,
         (SELECT COUNT(*) FROM players p WHERE p.card_id = cards.id AND p.deleted_at IS NULL) AS player_count
       FROM cards WHERE board_id = ? AND deleted_at IS NULL ORDER BY lane, position, id LIMIT ?`,
    )
    .all(boardId, MAX_CARDS);
  return {
    title,
    lanes: LANES.map((lane) => ({
      id: lane.id,
      name: lane.name,
      cards: sortLane(lane.id, rows.filter((r) => r.lane === lane.id)).map((r, i) => card(r, i + 1)),
    })),
  };
}
