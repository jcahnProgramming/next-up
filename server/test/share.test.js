import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { RETIRE_MS } from '../boards/retire.js';
import { listEvents } from '../core/events.js';
import { checkShareTitle } from '../core/shareRules.js';
import { startApp } from './helpers.js';
import { openStream } from './stream.js';

const PW = 'raid night 8pm';
const NEW_PW = 'new raid night 9pm';

/** One browser on one board: the request helper with its cookie and path filled in. */
async function browser(app, code, password) {
  const made = await app.request('/api/boards', { method: 'POST', body: { code, password, actor: 'Path' } });
  assert.equal(made.status, 201);
  const b = {
    code,
    cookie: made.cookie,
    id: app.db.prepare('SELECT id FROM boards WHERE code = ?').pluck().get(code),
    call: (path, method = 'GET', body) =>
      app.request(`/api/boards/${code}${path}`, { method, cookie: b.cookie, body: method === 'GET' ? undefined : { actor: 'Path', ...body } }),
    share: async () => (await b.call('/share', 'POST')).body.share.token,
    addCard: async (body) => (await b.call('/cards', 'POST', { lane: 'up_next', ...body })).body.card,
    schedule: () => b.call('/deletion', 'POST', { confirm: code }),
    restore: () => b.call('/deletion', 'DELETE'),
  };
  return b;
}
const view = (app, token, opts) => app.request(`/api/shared/${token}`, opts);
const watch = (app, token, opts = {}) => openStream(app, null, { path: `/api/shared/${token}/live`, tab: null, ...opts });
const types = (app, id) => listEvents(app.db, id, { limit: 100 }).events.map((e) => e.type);
const DEAD = { error: 'This link doesn’t work any more.', code: 'link_gone' };

/** Asserts no message arrives on a stream for a moment. */
async function quiet(stream, why) {
  await assert.rejects(stream.event(150), /no frame in time/, why);
}

describe('what a shared page is sent', () => {
  // One marker for each thing that must never reach a viewer or a key.
  const M = {
    code: 'mark-code-7f3a',
    info: 'MARK-INFO-51c9 connect 192.0.2.7:27015',
    player: 'MarkPlayer-88d2',
    actor: 'MarkActor-c4e1',
    oldTitle: 'MarkOldTitle-19ab',
    password: 'MarkPassword-0b6d',
  };
  const needles = ['mark-code-7f3a', 'mark-info-51c9', '192.0.2.7', 'markplayer-88d2', 'markactor-c4e1', 'markoldtitle-19ab', 'markpassword-0b6d'];
  const clean = (text, where) => {
    for (const n of needles) assert.ok(!text.toLowerCase().includes(n), `${n} in ${where}: ${text.slice(0, 300)}`);
  };
  const headersOf = (r) => JSON.stringify([...r.headers]);

  test('exactly the allowed fields, and none of the markers in the page, its API, its signals, its errors or a key’s answers', async () => {
    const app = await startApp();
    try {
      const made = await app.request('/api/boards', { method: 'POST', body: { code: M.code, password: M.password, actor: M.actor } });
      const cookie = made.cookie;
      const call = (path, method = 'GET', body) =>
        app.request(`/api/boards/${M.code}${path}`, { method, cookie, body: method === 'GET' ? undefined : { actor: M.actor, ...body } });
      let card = (await call('/cards', 'POST', { title: M.oldTitle, lane: 'now_playing', serverInfo: M.info, goLive: '2026-10-24', logo: 'valheim' })).body.card;
      await call(`/cards/${card.id}/players`, 'POST', { name: M.player });
      card = (await call(`/cards/${card.id}`, 'PATCH', { version: card.version, title: 'Valheim' })).body.card;
      await call('/cards', 'POST', { title: 'Dune', lane: 'now_playing' });
      const { token } = (await call('/share', 'POST')).body.share;
      const readKey = (await call('/keys', 'POST', { name: 'Reader', permission: 'read' })).body.secret;
      const moveKey = (await call('/keys', 'POST', { name: 'Mover', permission: 'move' })).body.secret;
      const asKey = (key, path, opts = {}) => app.request(`/api/app${path}`, { ...opts, headers: { authorization: `Bearer ${key}` } });

      const texts = [];
      const keep = (r, where) => {
        texts.push([`${r.text} ${headersOf(r)}`, where]);
        return r;
      };

      const shared = keep(await view(app, token), 'shared answer');
      assert.deepEqual(shared.body, {
        title: 'Shared board',
        lanes: [
          { id: 'up_next', name: 'Up Next', cards: [] },
          {
            id: 'now_playing',
            name: 'Now Playing',
            cards: [
              { title: 'Valheim', logo: 'valheim', goLive: '2026-10-24', playerCount: 1 },
              { title: 'Dune', logo: null, goLive: null, playerCount: 0 },
            ],
          },
          { id: 'played', name: 'Played', cards: [] },
        ],
      });
      assert.deepEqual(shared.setCookie, []);

      const keyed = keep(await asKey(readKey, '/board'), 'key answer');
      const [first, second] = keyed.body.lanes[1].cards;
      assert.deepEqual(first, { id: card.id, position: 1, title: 'Valheim', logo: 'valheim', goLive: '2026-10-24', playerCount: 1 });
      assert.deepEqual(Object.keys(second), ['id', 'position', 'title', 'logo', 'goLive', 'playerCount']);
      assert.deepEqual(Object.keys(keyed.body), ['title', 'lanes']);
      assert.deepEqual(keyed.setCookie, []);

      // The page itself (when the client is built) and every kind of error.
      const page = await fetch(`${app.base}/s/${token}`);
      texts.push([`${await page.text()} ${JSON.stringify([...page.headers])}`, 'page']);
      const move = (key, id, body) => asKey(key, `/cards/${id}/move`, { method: 'POST', body });
      keep(await app.request(`/api/shared/${token}`, { method: 'POST', body: {} }), 'shared write');
      keep(await app.request(`/api/shared/${token}x`), 'wrong link');
      keep(await app.request(`/api/shared/${token}/cards`), 'shared sub-path');
      keep(await asKey('nuk_wrong', '/board'), 'bad key');
      keep(await asKey(readKey, '/nothing'), 'key 404');
      keep(await move(readKey, card.id, { lane: 'played', position: 1 }), 'read key move');
      keep(await move(moveKey, card.id, { lane: 'nowhere', position: 1 }), 'bad lane');
      keep(await move(moveKey, 999, { lane: 'played', position: 1 }), 'no such card');

      // Every message on the live signal, through a visible change, invisible ones and the end.
      const live = await watch(app, token);
      const frames = [];
      const next = async () => {
        const f = await live.event();
        frames.push(f);
        return f?.event;
      };
      assert.equal(await next(), 'ready');
      assert.equal(keep(await move(moveKey, card.id, { lane: 'played', position: 1, requestId: 'a' }), 'move').status, 200);
      assert.equal(await next(), 'changed');
      keep(await move(moveKey, card.id, { lane: 'played', position: 1, requestId: 'a' }), 'repeated move');
      keep(await move(moveKey, card.id, { lane: 'up_next', position: 1, requestId: 'a' }), 'reused id');
      await call(`/cards/${card.id}/players`, 'POST', { name: `${M.player}2` });
      assert.equal(await next(), 'changed');
      await call('/deletion', 'POST', { confirm: M.code });
      assert.equal(await next(), 'ended');
      assert.equal(await live.event(), null);
      for (const f of frames) assert.deepEqual(f, { id: undefined, event: f.event, data: {} });
      texts.push([JSON.stringify(frames), 'live signal']);

      keep(await view(app, token), 'link while deleting');
      keep(await move(moveKey, card.id, { lane: 'up_next', position: 1 }), 'move while deleting');
      for (const [text, where] of texts) clean(text, where);
    } finally {
      await app.close();
    }
  });

  test('changes a viewer can’t see send no signal', async () => {
    const app = await startApp();
    try {
      const b = await browser(app, 'quiet-one', PW);
      let card = await b.addCard({ title: 'Rust' });
      const live = await watch(app, await b.share());
      assert.equal((await live.event()).event, 'ready');
      card = (await b.call(`/cards/${card.id}`, 'PATCH', { version: card.version, serverInfo: 'a new address' })).body.card;
      assert.equal(card.serverInfo, 'a new address');
      const pw = await b.call('/password', 'POST', { current: PW, password: NEW_PW });
      b.cookie = pw.cookie;
      await b.call('/keys', 'POST', { name: 'Reader', permission: 'read' });
      await quiet(live, 'server info, password and key changes are invisible');
      await b.call(`/cards/${card.id}`, 'PATCH', { version: card.version, title: 'Rust 2' });
      assert.equal((await live.event()).event, 'changed');
      await b.call('/share', 'PATCH', { title: 'Raid plans' });
      assert.equal((await live.event()).event, 'changed');
      live.close();
    } finally {
      await app.close();
    }
  });
});

describe('the share link', () => {
  let app;
  before(async () => {
    app = await startApp();
  });
  after(() => app.close());

  test('the first press makes it, later ones answer the same one; neither the token nor its hash is logged or stored plain', async () => {
    const b = await browser(app, 'first-press');
    assert.deepEqual((await b.call('/share')).body, { share: { on: false, token: null, title: null } });
    const first = await b.call('/share', 'POST');
    assert.equal(first.status, 201);
    const { token } = first.body.share;
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    const again = await b.call('/share', 'POST');
    assert.equal(again.status, 200);
    assert.equal(again.body.share.token, token);
    assert.equal((await b.call('/share')).body.share.token, token);
    assert.deepEqual(types(app, b.id), ['share.created', 'board.created']);
    const stored = app.db.prepare('SELECT * FROM share_links WHERE board_id = ?').get(b.id);
    assert.ok(!JSON.stringify({ ...stored, s: stored.salt.toString('base64url'), h: stored.token_hash.toString('base64url') }).includes(token));
    const [event] = listEvents(app.db, b.id, { limit: 1 }).events;
    assert.deepEqual([event.payload, event.actor, event.restorable], [{}, 'Path', false]);
  });

  test('New link: the old one stops at once, open viewers included, and looks like any wrong one', async () => {
    const b = await browser(app, 'new-link');
    const old = await b.share();
    const viewer = await watch(app, old);
    assert.equal((await viewer.event()).event, 'ready');
    const fresh = (await b.call('/share/new', 'POST')).body.share.token;
    assert.notEqual(fresh, old);
    assert.deepEqual(await viewer.event(), { id: undefined, event: 'ended', data: {} });
    assert.equal(await viewer.event(), null);
    assert.equal((await view(app, fresh)).status, 200);

    const off = await browser(app, 'switched-off');
    const offToken = await off.share();
    const offViewer = await watch(app, offToken);
    await offViewer.event();
    assert.deepEqual((await off.call('/share', 'DELETE')).body.share, { on: false, token: null, title: null });
    assert.equal((await offViewer.event()).event, 'ended');

    const gone = await browser(app, 'going-away');
    const goneToken = await gone.share();
    await gone.schedule();

    // Old, switched off, deleting, never existed, malformed, undecodable: one answer, byte for byte, headers too.
    const answers = [];
    const date = (r) => JSON.stringify([...r.headers].filter(([k]) => k !== 'date'));
    for (const t of [old, offToken, goneToken, 'A'.repeat(43), 'short', '%zz', 'new-link', `${fresh}/cards`, `${old}/live`, '']) {
      const r = await view(app, t, { ip: '198.51.100.1' });
      assert.equal(r.status, 404, t);
      assert.deepEqual(r.body, DEAD);
      answers.push(`${r.text}${date(r)}`);
    }
    assert.equal(new Set(answers).size, 1);
    // Turning it on again is a new link, never the old one back.
    assert.notEqual(await off.share(), offToken);
    assert.equal((await view(app, offToken)).status, 404);
    assert.deepEqual(types(app, off.id), ['share.created', 'share.turned_off', 'share.created', 'board.created']);
  });

  test('while sharing is off there is nothing to replace or title', async () => {
    const b = await browser(app, 'nothing-yet');
    assert.equal((await b.call('/share/new', 'POST')).body.code, 'not_shared');
    assert.equal((await b.call('/share', 'PATCH', { title: 'x' })).body.code, 'not_shared');
    assert.equal((await b.call('/share', 'DELETE')).status, 200);
    assert.deepEqual(types(app, b.id), ['board.created']);
  });

  test('the title: 60 characters, never the board’s code, back to "Shared board" when cleared', async () => {
    const b = await browser(app, 'pnc-raids');
    const token = await b.share();
    const title = async (t) => b.call('/share', 'PATCH', { title: t });
    assert.equal((await title('é'.repeat(60))).status, 200);
    assert.equal((await title('x'.repeat(61))).body.field, 'title');
    for (const t of ['pnc-raids', 'PNC-Raids', 'Our PNC-RAIDS board', 'PNC raids', ' pnc_raids! ']) {
      const r = await title(t);
      assert.equal(r.status, 400, t);
      assert.ok(!r.text.toLowerCase().includes('pnc-raids'));
    }
    assert.equal((await title('  Autumn   raids ')).body.share.title, 'Autumn raids');
    assert.equal((await view(app, token)).body.title, 'Autumn raids');
    await title('');
    assert.equal((await view(app, token)).body.title, 'Shared board');
    assert.equal(checkShareTitle('Rusty nights', 'rust').ok, true); // only as a word of its own
    assert.equal((await title(7)).status, 400);
  });

  test('changing the password keeps the link, unless a new one is asked for with it', async () => {
    const b = await browser(app, 'pw-share', PW);
    const token = await b.share();
    assert.equal((await view(app, token)).status, 200); // no password asked
    b.cookie = (await b.call('/password', 'POST', { current: PW, password: NEW_PW })).cookie;
    assert.equal((await view(app, token)).status, 200);
    b.cookie = (await b.call('/password', 'POST', { current: NEW_PW, password: PW, newLink: true })).cookie;
    assert.equal((await view(app, token)).status, 404);
    const now = (await b.call('/share')).body.share.token;
    assert.equal((await view(app, now)).status, 200);
    assert.deepEqual(types(app, b.id).slice(0, 2), ['share.replaced', 'board.password_changed']);
    // Never shared: asking for a new link with the password doesn't start sharing.
    const c = await browser(app, 'pw-unshared', PW);
    c.cookie = (await c.call('/password', 'POST', { current: PW, password: NEW_PW, newLink: true })).cookie;
    assert.equal((await c.call('/share')).body.share.on, false);
  });

  test('managing it needs edit access, and a link gives none', async () => {
    const b = await browser(app, 'locked-share', PW);
    const token = await b.share();
    for (const [path, method] of [['/share', 'GET'], ['/share', 'POST'], ['/share/new', 'POST'], ['/share', 'PATCH'], ['/share', 'DELETE'], ['/keys', 'GET'], ['/keys', 'POST'], ['/keys/1', 'DELETE']]) {
      const r = await app.request(`/api/boards/locked-share${path}`, {
        method, body: method === 'GET' ? undefined : {}, cookie: `nu_access=${token}`, headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(r.status, 403, `${method} ${path}`);
      assert.deepEqual(r.body, { status: 'locked', code: 'locked-share' });
    }
    // A viewer can't write to anything, whatever the address, and learns nothing about the token by trying.
    const before = types(app, b.id).length;
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      for (const path of ['', '/live', '/cards', '/cards/1/move', '/share']) {
        for (const t of [token, 'A'.repeat(43)]) {
          const r = await app.request(`/api/shared/${t}${path}`, { method, body: {} });
          assert.equal(r.status, 405);
          assert.equal(r.body.code, 'view_only');
        }
      }
    }
    assert.equal(types(app, b.id).length, before);
  });

  test('links that don’t work are limited per network; past the limit even a working one isn’t checked', async () => {
    const b = await browser(app, 'limited-share');
    const token = await b.share();
    const ip = '203.0.113.77';
    for (let i = 0; i < 30; i++) assert.equal((await view(app, 'B'.repeat(43), { ip })).status, 404);
    const [bad, good] = [await view(app, 'B'.repeat(43), { ip }), await view(app, token, { ip })];
    assert.equal(bad.status, 429);
    assert.equal(good.status, 429);
    assert.equal(bad.text, good.text);
    assert.ok(Number(bad.headers.get('retry-after')) > 0);
    assert.equal((await view(app, token, { ip: '203.0.113.78' })).status, 200);
    app.clock.advance(15 * 60 * 1000 + 1000);
    assert.equal((await view(app, token, { ip })).status, 200);
  });

  test('never indexed or stored: the page and its API say so, working link or not', async () => {
    const b = await browser(app, 'headers-share');
    const token = await b.share();
    for (const path of [`/api/shared/${token}`, '/api/shared/nope', `/s/${token}`, '/s/nope', '/s/%zz', `/S/${token}`]) {
      const r = await fetch(`${app.base}${path}`);
      await r.text();
      assert.match(r.headers.get('x-robots-tag'), /noindex/, path);
      assert.equal(r.headers.get('cache-control'), 'no-store', path);
      assert.equal(r.headers.get('set-cookie'), null);
    }
  });

  test('viewers and editors are counted apart, and a board nobody watches holds nothing', async () => {
    const small = await startApp({ live: { limits: { perNetwork: 5, perBoard: 1, total: 5 } } });
    try {
      const b = await browser(small, 'crowded');
      const token = await b.share();
      const one = await watch(small, token);
      await one.event();
      const two = await watch(small, token);
      assert.equal(two.status, 429);
      const editor = await openStream(small, 'crowded', { cookie: b.cookie });
      assert.equal(editor.status, 200);
      assert.equal((await editor.event()).event, 'ready');
      one.close();
      editor.close();
      const { viewers } = small;
      for (let i = 0; i < 50 && viewers.stats().streams; i++) await new Promise((r) => setTimeout(r, 10));
      assert.deepEqual(viewers.stats(), { streams: 0, boards: 0, networks: 0, timer: false });
    } finally {
      await small.close();
    }
  });
});

describe('deleting, restoring and purging', () => {
  test('a board being deleted can’t be viewed; restoring it brings the same link back; purging removes link and keys', async () => {
    const app = await startApp();
    try {
      const b = await browser(app, 'comes-back');
      const token = await b.share();
      const { secret } = (await b.call('/keys', 'POST', { name: 'Mover', permission: 'move' })).body;
      const card = await b.addCard({ title: 'Rust' });
      const asKey = (path, opts = {}) => app.request(`/api/app${path}`, { ...opts, headers: { authorization: `Bearer ${secret}` } });
      const move = (requestId, lane = 'played') => asKey(`/cards/${card.id}/move`, { method: 'POST', body: { lane, position: 1, requestId } });
      assert.equal((await move('one')).status, 200);
      const viewer = await watch(app, token);
      await viewer.event();

      await b.schedule();
      assert.equal((await viewer.event()).event, 'ended');
      assert.deepEqual((await view(app, token)).body, DEAD);
      assert.equal((await asKey('/board')).status, 200);
      const refused = await move('two', 'up_next');
      assert.deepEqual([refused.status, refused.body.code], [409, 'board_deleting']);
      for (const [path, method, body] of [['/share/new', 'POST'], ['/share', 'DELETE'], ['/share', 'PATCH', { title: 'x' }], ['/keys', 'POST', { name: 'n', permission: 'read' }], ['/keys/1', 'DELETE']]) {
        assert.equal((await b.call(path, method, body)).body.code, 'board_deleting', `${method} ${path}`);
      }

      await b.restore();
      assert.equal((await view(app, token)).status, 200);
      assert.equal((await move('two', 'up_next')).body.moved, true); // a refusal didn't use the id up

      await b.schedule();
      app.clock.advance(RETIRE_MS + 1000);
      assert.equal((await asKey('/board')).status, 401); // gone at its deadline, swept or not
      app.sweep();
      for (const t of ['boards', 'share_links', 'app_keys', 'app_key_moves', 'cards', 'events']) {
        assert.equal(app.db.prepare(`SELECT COUNT(*) FROM ${t}`).pluck().get(), 0, t);
      }

      // SQLite gives the next board the purged one's id: its first link must not be the old board's.
      const next = await browser(app, 'next-tenant');
      assert.equal(next.id, b.id);
      assert.notEqual(await next.share(), token);
      assert.deepEqual((await view(app, token)).body, DEAD);
      assert.equal((await asKey('/board')).status, 401);
    } finally {
      await app.close();
    }
  });
});

test('a server error on a shared page or a key’s request is logged without the token or the key', async () => {
  const app = await startApp();
  const lines = [];
  const error = console.error;
  try {
    const b = await browser(app, 'log-check');
    const token = await b.share();
    const { secret } = (await b.call('/keys', 'POST', { name: 'Reader', permission: 'read' })).body;
    app.db.exec('ALTER TABLE cards RENAME TO cards_gone'); // both answers now fail with a 500
    console.error = (l) => lines.push(String(l));
    const shared = await app.request(`/api/shared/${token}`);
    const keyed = await app.request('/api/app/board', { headers: { authorization: `Bearer ${secret}` } });
    console.error = error;
    for (const r of [shared, keyed]) {
      assert.equal(r.status, 500);
      assert.deepEqual(r.body, { error: 'Internal server error' });
    }
    assert.equal(lines.length, 2);
    assert.match(lines[0], /GET \/api\/shared\/:token failed/);
    for (const secretText of [token, secret, secret.slice(4), 'log-check']) assert.ok(!lines.join('\n').includes(secretText));
  } finally {
    console.error = error;
    await app.close();
  }
});
