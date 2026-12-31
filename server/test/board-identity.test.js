import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { describe, test } from 'node:test';
import Database from 'better-sqlite3';
import { RETIRE_MS } from '../boards/retire.js';
import { runMigrations } from '../core/migrations.js';
import { hashPassword } from '../core/passwords.js';
import { coreMigrations } from '../core/schema.js';
import { shareLinks } from '../share/links.js';
import { keyStore, newKey } from '../keys/store.js';
import { startApp } from './helpers.js';
import { openStream } from './stream.js';

// SQLite gives a purged board's id (and its cards' and events' ids) to the next board. Nothing that opened the old
// board may open, follow or change the new one, even on the same code.

const PW = 'raid night 8pm';
const NEW_PW = 'another password';
const post = (app, path, body, cookie, more) => app.request(path, { method: 'POST', body, cookie, ...more });
const idOf = (app, code) => app.db.prepare('SELECT id FROM boards WHERE code = ?').pluck().get(code);

/** Deletes `code` and moves the clock past its 24 hours; sweep: false leaves the erasing to whatever comes next. */
async function erase(app, code, cookie, { sweep = true } = {}) {
  assert.equal((await post(app, `/api/boards/${code}/deletion`, { confirm: code }, cookie)).status, 200);
  app.clock.advance(RETIRE_MS);
  if (sweep) assert.equal(app.sweep().length, 1);
}

function migrated(db, migrations) {
  const log = console.log;
  console.log = () => {};
  try {
    runMigrations(db, 'core', migrations);
  } finally {
    console.log = log;
  }
}

describe('a new board on an erased board’s code and id', () => {
  test('the old board’s access opens nothing: the ordinary lock screen; the new password works, and lasts', async () => {
    const app = await startApp();
    try {
      const old = (await post(app, '/api/boards', { code: 'reused', password: PW })).cookie;
      const id = idOf(app, 'reused');
      await erase(app, 'reused', old);
      const maker = (await post(app, '/api/boards', { code: 'reused', password: NEW_PW })).cookie;
      assert.equal(idOf(app, 'reused'), id, 'the case under test: SQLite reused the id');

      for (const path of ['', '/cards', '/history', '/share', '/keys', '/live']) {
        const r = await app.request(`/api/boards/reused${path}`, { cookie: old });
        assert.equal(r.status, 403, path);
        assert.deepEqual(r.body, { status: 'locked', code: 'reused' }, path); // no "password changed": it isn't that board
      }
      assert.equal((await post(app, '/api/boards/reused/cards', { title: 'Rust', lane: 'up_next' }, old)).status, 403);
      assert.equal((await post(app, '/api/boards/reused/unlock', { password: PW }, old)).status, 401);
      const unlocked = await post(app, '/api/boards/reused/unlock', { password: NEW_PW }, old);
      assert.equal(unlocked.status, 200);
      for (const cookie of [unlocked.cookie, maker]) assert.equal((await app.request('/api/boards/reused/cards', { cookie })).status, 200);
    } finally {
      await app.close();
    }
  });

  test('a password change still being checked when its board is erased never lands on the new one', async () => {
    const app = await startApp();
    try {
      const old = (await post(app, '/api/boards', { code: 'midway', password: PW })).cookie;
      const id = idOf(app, 'midway');
      const pending = post(app, '/api/boards/midway/password', { current: PW, password: 'not theirs to set' }, old);
      // While that hashes: the old board goes and a new one takes its id, straight in the database.
      const hash = await hashPassword(NEW_PW);
      app.db.exec(`UPDATE boards SET deleted_at = '2026-01-01T00:00:00.000Z' WHERE id = ${id};
        DELETE FROM events WHERE board_id = ${id}; DELETE FROM boards WHERE id = ${id};`);
      app.db.prepare('INSERT INTO boards (id, code, password_hash, password_version) VALUES (?, ?, ?, 1)').run(id, 'midway', hash);
      const r = await pending;
      assert.equal(r.status, 403);
      assert.deepEqual(r.body, { status: 'locked', code: 'midway' });
      assert.equal(app.db.prepare('SELECT password_hash FROM boards WHERE id = ?').pluck().get(id), hash);
    } finally {
      await app.close();
    }
  });

  test('live streams: one left over ends rather than following the new board; a page that had the old one is told', async () => {
    const app = await startApp();
    try {
      const cookie = (await post(app, '/api/boards', { code: 'streamed' })).cookie;
      const made = (await app.request('/api/boards/streamed', { cookie })).body.board.createdAt;
      const id = idOf(app, 'streamed');
      const s = await openStream(app, 'streamed', { cookie });
      assert.equal((await s.event()).event, 'ready');
      // Erased and replaced without the hub hearing of it.
      app.db.exec(`UPDATE boards SET deleted_at = '2026-01-01T00:00:00.000Z' WHERE id = ${id};
        DELETE FROM events WHERE board_id = ${id}; DELETE FROM boards WHERE id = ${id};`);
      await post(app, '/api/boards', { code: 'streamed' });
      assert.equal(idOf(app, 'streamed'), id);
      await post(app, '/api/boards/streamed/cards', { title: 'Not for the old page', lane: 'up_next' });
      assert.equal((await s.event()).event, 'gone');
      assert.equal(await s.event(), null);

      const path = (m) => `/api/boards/streamed/live?since=1&made=${encodeURIComponent(m)}`;
      const back = await app.request(path(made));
      assert.equal(back.status, 404);
      assert.deepEqual(back.body, { status: 'replaced', code: 'streamed' });
      const now = (await app.request('/api/boards/streamed')).body.board.createdAt;
      const res = await fetch(app.base + path(now));
      assert.equal(res.status, 200);
      await res.body.cancel();
    } finally {
      await app.close();
    }
  });

  test('share links and app keys of the erased board open nothing', async () => {
    const app = await startApp();
    try {
      const old = (await post(app, '/api/boards', { code: 'linked', password: PW })).cookie;
      const id = idOf(app, 'linked');
      const { token } = (await post(app, '/api/boards/linked/share', {}, old)).body.share;
      const { key, secret } = (await post(app, '/api/boards/linked/keys', { name: 'App', permission: 'move' }, old)).body;
      await erase(app, 'linked', old, { sweep: false });
      const mine = (await post(app, '/api/boards', { code: 'linked', password: PW })).cookie;
      assert.equal(idOf(app, 'linked'), id);
      const fresh = (await post(app, '/api/boards/linked/share', {}, mine)).body.share.token;
      const made = (await post(app, '/api/boards/linked/keys', { name: 'App', permission: 'move' }, mine)).body;
      assert.notEqual(fresh, token);
      assert.notEqual(made.key.id, key.id);
      assert.equal((await app.request(`/api/shared/${token}`)).body.code, 'link_gone');
      assert.equal((await app.request(`/api/shared/${fresh}`)).status, 200);
      assert.equal((await app.request('/api/app/board', { headers: { authorization: `Bearer ${secret}` } })).status, 401);
      assert.equal((await app.request('/api/app/board', { headers: { authorization: `Bearer ${made.secret}` } })).status, 200);
    } finally {
      await app.close();
    }
  });
});

for (const [version, before] of [['1.0.2', '007'], ['1.1.0', '008']]) {
  test(`updating a ${version} database: everything survives, old access gets the lock screen, unlocking again lasts`, async () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    migrated(db, coreMigrations.filter((m) => m.id < before));
    const hash = await hashPassword(PW);
    db.prepare("INSERT INTO boards (id, code, password_hash, password_version) VALUES (1, 'locked-one', ?, 3), (2, 'open-one', NULL, 0)").run(hash);
    for (const id of [1, 2]) {
      db.prepare("INSERT INTO cards (id, board_id, lane, position, title, server_info) VALUES (?, ?, 'played', 'V', 'Valheim', 'port 2456')").run(id, id);
      db.prepare("INSERT INTO players (board_id, card_id, name, name_key) VALUES (?, ?, 'Larias', 'larias')").run(id, id);
      db.prepare("INSERT INTO events (board_id, type, actor, payload) VALUES (?, 'board.created', 'Path', ?)").run(id, JSON.stringify({ hasPassword: id === 1 }));
    }
    const secret = newKey();
    let token = null;
    if (version === '1.1.0') {
      shareLinks(() => db).issue(1);
      token = shareLinks(() => db).describe(1).token;
      keyStore(() => db).insert(1, { name: 'App', permission: 'read', key: secret }, Date.now());
    }
    // Access as 1.1.0 and earlier gave it: signed over the id and version alone.
    const signing = db.prepare("SELECT value FROM server_secrets WHERE name = 'access_grant_key'").pluck().get();
    const oldGrant = (id, v) => `nu_access=${id}.${v}.${createHmac('sha256', signing).update(`grant|${id}|${v}`).digest('base64url')}`;
    const tables = ['cards', 'players', 'events', ...(token ? ['share_links', 'app_keys'] : [])];
    const all = () => tables.map((t) => db.prepare(`SELECT * FROM ${t} ORDER BY 1`).all());
    const boards = () => db.prepare('SELECT id, code, password_hash, password_version, created_at, deleted_at FROM boards ORDER BY id').all();
    const was = [all(), boards()];
    migrated(db, coreMigrations);
    assert.deepEqual([all(), boards()], was);

    const salts = db.prepare('SELECT access_salt FROM boards').pluck().all();
    assert.equal(new Set(salts.map((s) => s.toString('hex'))).size, 2);
    assert.ok(salts.every((s) => s.length === 16));
    assert.throws(() => db.prepare('UPDATE boards SET access_salt = randomblob(16) WHERE id = 1').run(), /for life/);
    assert.throws(() => db.prepare('UPDATE boards SET access_salt = NULL WHERE id = 1').run(), /for life/);

    const app = await startApp({ db: () => db });
    try {
      for (const v of [2, 3]) {
        const r = await app.request('/api/boards/locked-one', { cookie: oldGrant(1, v) });
        assert.equal(r.status, 403);
        assert.deepEqual(r.body, { status: 'locked', code: 'locked-one' });
      }
      const again = await post(app, '/api/boards/locked-one/unlock', { password: PW }, oldGrant(1, 3));
      assert.equal(again.status, 200);
      for (let i = 0; i < 2; i++) {
        assert.equal((await app.request('/api/boards/locked-one/cards', { cookie: again.cookie })).body.cards[0].serverInfo, 'port 2456');
        app.clock.advance(30 * RETIRE_MS);
      }
      // An open board just opens, and quietly gets a new grant.
      const open = await app.request('/api/boards/open-one', { cookie: oldGrant(2, 0) });
      assert.equal(open.status, 200);
      assert.match(open.cookie, /^nu_access=2\.0\./);
      if (token) {
        assert.equal((await app.request(`/api/shared/${token}`)).status, 200);
        assert.equal((await app.request('/api/app/board', { headers: { authorization: `Bearer ${secret}` } })).status, 200);
      }
    } finally {
      await app.close();
      db.close();
    }
  });
}
