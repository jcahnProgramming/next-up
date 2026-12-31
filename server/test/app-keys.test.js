import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import Database from 'better-sqlite3';
import { runBackup } from '../core/backup.js';
import { listEvents } from '../core/events.js';
import { runMigrations } from '../core/migrations.js';
import { coreMigrations } from '../core/schema.js';
import { startApp } from './helpers.js';
import { openStream } from './stream.js';

describe('app keys', () => {
  let app;
  let n = 0;
  before(async () => {
    app = await startApp();
  });
  after(() => app.close());

  // A board with three cards in Up Next (Rust, Dune, Palworld) and a "Read and move cards" key.
  async function setup(permission = 'move') {
    const code = `keys-${++n}`;
    const cookie = (await app.request('/api/boards', { method: 'POST', body: { code, actor: 'Path' } })).cookie;
    const call = (path, method = 'GET', body) =>
      app.request(`/api/boards/${code}${path}`, { method, cookie, body: method === 'GET' ? undefined : { actor: 'Path', ...body } });
    const cards = {};
    for (const title of ['Rust', 'Dune', 'Palworld']) cards[title] = (await call('/cards', 'POST', { title, lane: 'up_next' })).body.card.id;
    const make = (name, p) => call('/keys', 'POST', { name, permission: p });
    const { key, secret } = (await make('Raid helper', permission)).body;
    const as = (path, opts = {}, k = secret) => app.request(`/api/app${path}`, { ...opts, headers: { authorization: `Bearer ${k}`, ...opts.headers } });
    const move = (id, body, k) => as(`/cards/${id}/move`, { method: 'POST', body }, k);
    const order = async () => (await as('/board')).body.lanes.map((l) => l.cards.map((c) => c.title).join(','));
    const id = app.db.prepare('SELECT id FROM boards WHERE code = ?').pluck().get(code);
    return { code, cookie, call, cards, make, key, secret, as, move, order, id, events: () => listEvents(app.db, id, { limit: 100 }).events };
  }

  test('seen once, stored only as a hash, listed with name, permission and last used; at most five; logged without the key', async () => {
    const b = await setup();
    assert.match(b.secret, /^nuk_[A-Za-z0-9_-]{43}$/);
    const listed = await b.call('/keys');
    assert.equal(listed.body.limit, 5);
    assert.deepEqual(listed.body.keys, [{ id: b.key.id, name: 'Raid helper', permission: 'move', createdAt: b.key.createdAt, lastUsedAt: null }]);
    await b.as('/board');
    assert.equal((await b.call('/keys')).body.keys[0].lastUsedAt, new Date(app.clock.now()).toISOString());
    const row = app.db.prepare('SELECT * FROM app_keys WHERE id = ?').get(b.key.id);
    assert.ok(!JSON.stringify({ ...row, h: row.key_hash.toString('base64url') }).includes(b.secret.slice(4)));

    assert.equal((await b.make('raid HELPER', 'read')).body.field, 'name');
    assert.equal((await b.make('', 'read')).body.field, 'name');
    assert.equal((await b.make('x'.repeat(33), 'read')).body.field, 'name');
    assert.equal((await b.make('ok', 'edit')).body.field, 'permission');
    for (let i = 2; i <= 5; i++) assert.equal((await b.make(`Key ${i}`, 'read')).status, 201);
    assert.equal((await b.make('Key 6', 'read')).body.code, 'key_limit');
    // The database holds the cap too.
    assert.throws(
      () => app.db.prepare("INSERT INTO app_keys (board_id, name, permission, key_hash, created_at) VALUES (?, 'x', 'read', randomblob(32), 'now')").run(b.id),
      /at most 5/,
    );
    const history = await b.call('/history');
    assert.ok(!history.text.includes(b.secret.slice(4)));
    const made = history.body.events.find((e) => e.type === 'app_key.created' && e.line.subject === 'Raid helper');
    assert.equal(made.actor, 'Path');
    assert.equal(made.restorable, false);
    assert.equal((await b.call(`/history/${made.id}/restore`)).body.code, 'not_restorable');
  });

  test('Remove works at once, and is logged', async () => {
    const b = await setup();
    assert.equal((await b.as('/board')).status, 200);
    assert.deepEqual((await b.call(`/keys/${b.key.id}`, 'DELETE')).body.keys, []);
    assert.equal((await b.as('/board')).status, 401);
    assert.equal(b.events()[0].type, 'app_key.removed');
    assert.equal((await b.call(`/keys/${b.key.id}`, 'DELETE')).status, 200); // already gone: nothing more to log
    assert.equal(b.events().filter((e) => e.type === 'app_key.removed').length, 1);
    // A later key never takes a removed one's id, so a stale Remove can't hit it.
    assert.notEqual((await b.make('Raid helper', 'read')).body.key.id, b.key.id);
  });

  test('a move changes only lane and position, is logged under the key’s name, reaches the board live, and can be restored', async () => {
    const b = await setup();
    const live = await openStream(app, b.code, { cookie: b.cookie });
    assert.equal((await live.event()).event, 'ready');
    const before = app.db.prepare('SELECT * FROM cards WHERE id = ?').get(b.cards.Rust);
    // Whatever else is sent is ignored: no name of its own choosing, no edit riding along.
    const r = await b.move(b.cards.Rust, { lane: 'now_playing', position: 9, actor: 'Someone else', title: 'Hacked', serverInfo: 'x', goLive: '2027-01-01' });
    assert.deepEqual(r.body, {
      repeated: false,
      moved: true,
      card: { id: b.cards.Rust, position: 1, title: 'Rust', logo: null, goLive: null, playerCount: 0, lane: 'now_playing' },
    });
    const after = app.db.prepare('SELECT * FROM cards WHERE id = ?').get(b.cards.Rust);
    for (const k of ['title', 'logo', 'go_live', 'server_info', 'board_id', 'deleted_at']) assert.equal(after[k], before[k], k);
    const change = await live.event();
    assert.equal(change.data.entry.actor, 'Raid helper');
    assert.equal(change.data.own, false);
    live.close();
    const [event] = b.events();
    assert.equal(event.type, 'card.moved');
    assert.equal(event.restorable, true);
    const { token } = (await b.call(`/history/${event.id}/restore`)).body.preview;
    assert.equal((await b.call(`/history/${event.id}/restore`, 'POST', { token })).body.restored, true);
    assert.deepEqual(await b.order(), ['Rust,Dune,Palworld', '', '']);
  });

  test('position is where the card ends up, 1 at the top', async () => {
    const b = await setup();
    await b.move(b.cards.Rust, { lane: 'up_next', position: 2 });
    assert.deepEqual(await b.order(), ['Dune,Rust,Palworld', '', '']);
    await b.move(b.cards.Rust, { lane: 'up_next', position: 200 });
    assert.deepEqual(await b.order(), ['Dune,Palworld,Rust', '', '']);
    const same = await b.move(b.cards.Rust, { lane: 'up_next', position: 3 });
    assert.equal(same.body.moved, false);
    assert.equal(same.body.card.position, 3);
    for (const position of [0, -1, 1.5, '1', 201, undefined]) assert.equal((await b.move(b.cards.Rust, { lane: 'played', position })).body.field, 'position');
  });

  test('a repeated request id never moves a card twice', async () => {
    const b = await setup();
    const ask = { lane: 'played', position: 1, requestId: 'req:1' };
    assert.equal((await b.move(b.cards.Rust, ask)).body.moved, true);
    // Someone moves it on; the app's retry must not pull it back.
    await b.call(`/cards/${b.cards.Rust}/move`, 'POST', { lane: 'now_playing', index: 0 });
    const events = b.events().length;
    const again = await b.move(b.cards.Rust, ask);
    assert.equal(again.status, 200);
    assert.deepEqual([again.body.repeated, again.body.moved, again.body.card.lane], [true, false, 'now_playing']);
    assert.equal(b.events().length, events);
    // Sent several times at once: one move.
    const many = await Promise.all(Array.from({ length: 6 }, () => b.move(b.cards.Dune, { lane: 'played', position: 1, requestId: 'req:2' })));
    assert.equal(many.filter((r) => r.body.moved).length, 1);
    // The same id for another move is a mistake worth saying, not a silent success.
    assert.equal((await b.move(b.cards.Dune, ask)).body.code, 'request_id_reused');
    assert.equal((await b.move(b.cards.Rust, { ...ask, position: 2 })).body.code, 'request_id_reused');
    // A move that changed nothing counts as done too.
    assert.equal((await b.move(b.cards.Palworld, { lane: 'up_next', position: 1, requestId: 'req:3' })).body.moved, false);
    await b.call(`/cards/${b.cards.Palworld}/move`, 'POST', { lane: 'played', index: 0 });
    assert.equal((await b.move(b.cards.Palworld, { lane: 'up_next', position: 1, requestId: 'req:3' })).body.repeated, true);
    // Another key's ids are its own.
    const other = (await b.make('Second app', 'move')).body.secret;
    assert.equal((await b.move(b.cards.Rust, ask, other)).body.moved, true);
    // Still answered once its card is gone.
    const { version } = (await b.call('/cards')).body.cards.find((c) => c.id === b.cards.Rust);
    await b.call(`/cards/${b.cards.Rust}`, 'DELETE', { version });
    const gone = await b.move(b.cards.Rust, ask);
    assert.deepEqual([gone.status, gone.body.repeated, gone.body.card], [200, true, null]);
    for (const requestId of ['', 'x'.repeat(65), 'a b', 7, null]) assert.equal((await b.move(b.cards.Dune, { ...ask, requestId })).body.field, 'requestId');
  });

  test('a read key can’t write to any route, and no key can do anything but read and move', async () => {
    const r = await setup('read');
    const w = await setup('move');
    for (const b of [r, w]) {
      const count = b.events().length;
      for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
        for (const path of ['/board', '/cards', `/cards/${b.cards.Rust}`, `/cards/${b.cards.Rust}/players`, '/share', '/keys', '/keys/1', '/history/1/restore']) {
          const res = await b.as(path, { method, body: { title: 'x', name: 'x', version: 1, lane: 'played', position: 1 } });
          assert.equal(res.status, b === r ? 403 : 404, `${method} ${path}`);
        }
      }
      // On the browser's routes a key is nothing at all: a password board stays locked.
      assert.equal(b.events().length, count);
    }
    assert.equal((await r.move(r.cards.Rust, { lane: 'played', position: 1 })).body.code, 'read_only');
    await app.request('/api/boards', { method: 'POST', body: { code: 'key-vault', password: 'raid night 8pm' } });
    for (const [path, method] of [['', 'GET'], ['/cards', 'GET'], ['/cards', 'POST'], ['/keys', 'GET']]) {
      const res = await app.request(`/api/boards/key-vault${path}`, { method, body: method === 'GET' ? undefined : {}, headers: { authorization: `Bearer ${w.secret}` } });
      assert.deepEqual(res.body, { status: 'locked', code: 'key-vault' });
    }
    assert.equal((await app.request(`/api/shared/${w.secret}`)).status, 404);
  });

  test('a key can’t reach another board, or tell its cards from ones that don’t exist', async () => {
    const mine = await setup();
    const theirs = await setup();
    const other = await mine.move(theirs.cards.Rust, { lane: 'played', position: 1 });
    const none = await mine.move(999_999, { lane: 'played', position: 1 });
    assert.equal(other.status, 404);
    assert.equal(other.text, none.text);
    assert.deepEqual(await theirs.order(), ['Rust,Dune,Palworld', '', '']);
    assert.equal((await mine.as(`/board?code=${theirs.code}&board=${theirs.id}`)).text, (await mine.as('/board')).text);
    // Nor can someone on one board remove another's key.
    await mine.call(`/keys/${theirs.key.id}`, 'DELETE');
    assert.equal((await theirs.as('/board')).status, 200);
  });

  test('keys that don’t work all look the same and are limited per network; each key has its own limit', async () => {
    const b = await setup();
    const ip = '203.0.113.50';
    const texts = new Set();
    for (const h of [undefined, 'Bearer', 'Bearer nope', `Basic ${b.secret}`, b.secret, `Bearer ${b.secret}x`, `Bearer nuk_${'A'.repeat(43)}`]) {
      const r = await app.request('/api/app/board', { ip, headers: h ? { authorization: h } : {} });
      assert.equal(r.status, 401);
      texts.add(r.text);
    }
    assert.equal(texts.size, 1);
    for (let i = 7; i < 30; i++) await b.as('/board', { ip }, 'nuk_bad');
    assert.equal((await b.as('/board', { ip }, 'nuk_bad')).body.code, 'too_many_keys');
    assert.equal((await b.as('/board', { ip })).status, 429); // not even looked at
    assert.equal((await b.as('/board')).status, 200);
    // One key, 60 a minute, wherever it's used from; another key isn't slowed.
    const second = (await b.make('Second app', 'read')).body.secret;
    let last;
    for (let i = 0; i < 60; i++) last = await b.as('/board', { ip: `198.51.100.${i}` });
    assert.equal(last.body.code, 'too_many_requests');
    assert.ok(last.body.retryAfter >= 1 && last.body.retryAfter <= 60);
    assert.equal((await b.as('/board', {}, second)).status, 200);
    app.clock.advance(61_000);
    assert.equal((await b.as('/board')).status, 200);
  });

  test('no CORS: a page on another site gets no permission to use a key', async () => {
    const b = await setup();
    const preflight = await fetch(`${app.base}/api/app/board`, {
      method: 'OPTIONS', headers: { origin: 'https://example.com', 'access-control-request-method': 'GET', 'access-control-request-headers': 'authorization' },
    });
    const got = await b.as('/board', { headers: { origin: 'https://example.com' } });
    for (const r of [preflight, got]) for (const [name] of r.headers) assert.ok(!name.startsWith('access-control-'), name);
  });
});

test('migration 007 adds to a database already in use, and a backup carries links and keys without either in plain text', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nu-keys-'));
  const db = new Database(join(dir, 'next-up.db'));
  const log = console.log;
  let app;
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    console.log = () => {};
    // A board made before this version, then the update.
    runMigrations(db, 'core', coreMigrations.filter((m) => m.id < '007'));
    db.prepare("INSERT INTO boards (code) VALUES ('from-before')").run();
    runMigrations(db, 'core', coreMigrations);
    console.log = log;
    app = await startApp({ db: () => db });
    const cookie = (await app.request('/api/boards/from-before')).cookie;
    const { token } = (await app.request('/api/boards/from-before/share', { method: 'POST', cookie, body: {} })).body.share;
    const { secret } = (await app.request('/api/boards/from-before/keys', { method: 'POST', cookie, body: { name: 'App', permission: 'read' } })).body;
    const { file } = await runBackup({ db, dir, now: Date.UTC(2026, 9, 16) });
    const copy = new Database(file, { readonly: true });
    assert.equal(copy.prepare('SELECT COUNT(*) FROM share_links').pluck().get(), 1);
    assert.equal(copy.prepare('SELECT COUNT(*) FROM app_keys').pluck().get(), 1);
    const bytes = copy.serialize();
    for (const s of [token, secret, secret.slice(4)]) assert.equal(bytes.includes(s), false);
    copy.close();
  } finally {
    console.log = log;
    await app?.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
