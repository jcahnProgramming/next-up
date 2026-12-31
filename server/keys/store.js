import { createHash, randomBytes } from 'node:crypto';
import { MAX_KEYS } from '../core/shareRules.js';

/**
 * App keys: how another app reads one board, or moves its cards (keys/api.js). A key is 256 random bits, shown once
 * when it's made; the database keeps only its SHA-256 (enough for a random key: there's nothing to guess from).
 */
const KEY = /^nuk_[A-Za-z0-9_-]{43}$/;
const hashOf = (key) => createHash('sha256').update(key).digest();
export const newKey = () => `nuk_${randomBytes(32).toString('base64url')}`;

// "Last used" is written at most this often per key: an app reading every few seconds isn't a write each time.
const TOUCH_MS = 60 * 1000;
const iso = (ms) => new Date(ms).toISOString();

/** What Settings says about a key. Never the key or its hash. */
export const keyBody = (row) => ({
  id: row.id,
  name: row.name,
  permission: row.permission,
  createdAt: row.created_at,
  lastUsedAt: row.last_used_at,
});

export function keyStore(db) {
  const cache = new Map();
  const st = (sql) => {
    if (!cache.has(sql)) cache.set(sql, db().prepare(sql));
    return cache.get(sql);
  };
  const COLS = 'id, board_id, name, permission, created_at, last_used_at';
  return {
    list: (boardId) => st(`SELECT ${COLS} FROM app_keys WHERE board_id = ? ORDER BY created_at, id LIMIT ${MAX_KEYS}`).all(boardId),
    byId: (boardId, id) => st(`SELECT ${COLS} FROM app_keys WHERE board_id = ? AND id = ? LIMIT 1`).get(boardId, id) ?? null,
    insert(boardId, { name, permission, key }, now) {
      const { lastInsertRowid } = st('INSERT INTO app_keys (board_id, name, permission, key_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(
        boardId, name, permission, hashOf(key), iso(now),
      );
      return Number(lastInsertRowid);
    },
    remove: (boardId, id) => st('DELETE FROM app_keys WHERE board_id = ? AND id = ?').run(boardId, id),
    /** The key as sent, with its board's `deleted_at`, or null. */
    find: (key) =>
      KEY.test(key)
        ? (st(
            `SELECT k.id, k.board_id, k.name, k.permission, k.last_used_at, b.deleted_at
             FROM app_keys k JOIN boards b ON b.id = k.board_id WHERE k.key_hash = ? LIMIT 1`,
          ).get(hashOf(key)) ?? null)
        : null,
    touch(row, now) {
      if (row.last_used_at && now - Date.parse(row.last_used_at) < TOUCH_MS) return;
      st('UPDATE app_keys SET last_used_at = ? WHERE id = ?').run(iso(now), row.id);
    },
    request: (keyId, requestId) =>
      st('SELECT card_id, lane, position FROM app_key_moves WHERE key_id = ? AND request_id = ? LIMIT 1').get(keyId, requestId) ?? null,
    remember: (keyId, requestId, { cardId, lane, position }) =>
      st('INSERT INTO app_key_moves (key_id, request_id, card_id, lane, position) VALUES (?, ?, ?, ?, ?)').run(keyId, requestId, cardId, lane, position),
  };
}
