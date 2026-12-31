import { createHash, createHmac, randomBytes } from 'node:crypto';

/**
 * A board's share link: /s/<token>, view only. At most one works at a time.
 *
 * The token is an HMAC-SHA256 (256 bits, 43 base64url characters) of the board id, the link's version and its salt,
 * under a key only this file reads (server_secrets.share_link_key). It is never stored: someone with edit access who
 * asks for it again gets it derived again, and the database keeps only its SHA-256, to look a link up by.
 */
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const hashOf = (token) => createHash('sha256').update(token).digest();

export function shareLinks(db) {
  const cache = new Map();
  const st = (sql) => {
    if (!cache.has(sql)) cache.set(sql, db().prepare(sql));
    return cache.get(sql);
  };
  let key = null;
  const derive = (boardId, version, salt) => {
    key ??= st("SELECT value FROM server_secrets WHERE name = 'share_link_key'").pluck().get();
    if (!key) throw new Error('share link key missing');
    return createHmac('sha256', key).update(`share|${boardId}|${version}|${salt.toString('hex')}`).digest('base64url');
  };
  const row = (boardId) => st('SELECT board_id, version, salt, token_hash, title FROM share_links WHERE board_id = ? LIMIT 1').get(boardId) ?? null;

  return {
    isOn: (boardId) => Boolean(row(boardId)?.token_hash),
    /** For someone with edit access: { on, token, title }; token null while sharing is off. */
    describe(boardId) {
      const r = row(boardId);
      const on = Boolean(r?.token_hash);
      return { on, token: on ? derive(r.board_id, r.version, r.salt) : null, title: r?.title ?? null };
    },
    /** Makes a link, the first or a new one: whatever link the board had stops working. Keeps the title. */
    issue(boardId) {
      const version = (row(boardId)?.version ?? 0) + 1;
      const salt = randomBytes(16);
      st(
        `INSERT INTO share_links (board_id, version, salt, token_hash) VALUES (?, ?, ?, ?)
         ON CONFLICT (board_id) DO UPDATE SET version = excluded.version, salt = excluded.salt, token_hash = excluded.token_hash`,
      ).run(boardId, version, salt, hashOf(derive(boardId, version, salt)));
    },
    turnOff: (boardId) => st('UPDATE share_links SET token_hash = NULL WHERE board_id = ?').run(boardId),
    setTitle: (boardId, title) => st('UPDATE share_links SET title = ? WHERE board_id = ?').run(title, boardId),
    /** The board a token opens now: { boardId, hash }, or null (wrong, old, switched off, or a board being deleted). */
    find(token) {
      if (!TOKEN.test(token)) return null;
      const hash = hashOf(token);
      const boardId = st(
        `SELECT s.board_id FROM share_links s JOIN boards b ON b.id = s.board_id
         WHERE s.token_hash = ? AND b.deleted_at IS NULL LIMIT 1`,
      ).pluck().get(hash);
      return boardId ? { boardId, hash: hash.toString('hex') } : null;
    },
    /** The hash of the link that opens this board now, as find() gives it, or null when none does. */
    activeHash(boardId) {
      const hash = st(
        `SELECT s.token_hash FROM share_links s JOIN boards b ON b.id = s.board_id
         WHERE s.board_id = ? AND b.deleted_at IS NULL LIMIT 1`,
      ).pluck().get(boardId);
      return hash ? hash.toString('hex') : null;
    },
  };
}
