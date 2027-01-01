import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { msToMidnight, formatShort, todayString } from '../../client/src/cards/dates.js';
import { isNavigating } from '../../client/src/chrome/inputMode.js';
import { landingIndex, sortLane } from '../core/laneOrder.js';
import getBoard from '../mcp/resolvers/getBoard.js';
import getCard from '../mcp/resolvers/getCard.js';
import { startApp } from './helpers.js';
import { openStream } from './stream.js';

// Played is a history: go-live date, newest first; the same date by title; no date last, in the order they had.

describe('the order rule (core/laneOrder.js)', () => {
  const c = (id, title, goLive, position) => ({ id, title, goLive, position });
  const cards = [c(1, 'Undated B', null, 'X'), c(2, 'rust', '2026-05-01', 'A'), c(3, 'Ärk', '2026-05-01', 'Z'), c(4, 'Undated A', null, 'B'), c(5, 'Dune', '2026-12-31', 'z'), c(6, 'Bellwright', '2026-05-01', 'M')];

  test('Played: newest first, the same date by title, no date last by stored key', () => {
    assert.deepEqual(sortLane('played', cards).map((x) => x.title), ['Dune', 'Ärk', 'Bellwright', 'rust', 'Undated A', 'Undated B']);
  });
  test('the other lanes: stored key only', () => {
    for (const lane of ['up_next', 'now_playing']) assert.deepEqual(sortLane(lane, cards).map((x) => x.id), [2, 4, 6, 1, 3, 5]);
  });
  test('it never depends on the order it was given, and takes database rows too', () => {
    const rows = cards.map(({ goLive, ...x }) => ({ ...x, go_live: goLive })).reverse();
    assert.deepEqual(sortLane('played', rows).map((x) => x.id), sortLane('played', cards).map((x) => x.id));
  });
  test('where a card moved in lands', () => {
    assert.equal(landingIndex('played', c(9, 'Conan', '2026-05-01', 'A'), cards), 3);
    assert.equal(landingIndex('played', c(9, 'Conan', null, 'A'), cards), 6);
  });
});

describe('Played on a board', () => {
  let app;
  let n = 0;
  before(async () => {
    app = await startApp();
  });
  after(() => app.close());

  async function setup() {
    const code = `played-${++n}`;
    const cookie = (await app.request('/api/boards', { method: 'POST', body: { code, actor: 'Path' } })).cookie;
    const call = (path, method = 'GET', body) =>
      app.request(`/api/boards/${code}${path}`, { method, cookie, body: method === 'GET' ? undefined : { actor: 'Path', ...body } });
    const add = async (title, lane = 'played', goLive = null) => (await call('/cards', 'POST', { title, lane, goLive })).body.card;
    const cards = async () => (await call('/cards')).body.cards;
    const titles = async (lane = 'played') => (await cards()).filter((c) => c.lane === lane).map((c) => c.title);
    const now = async (card) => (await cards()).find((c) => c.id === card.id);
    const edit = async (card, changes) => call(`/cards/${card.id}`, 'PATCH', { version: (await now(card)).version, ...changes });
    const move = (card, lane, index = 0, afterId) => call(`/cards/${card.id}/move`, 'POST', { lane, index, afterId });
    const events = async () => (await call('/history?limit=100')).body.events;
    const latest = async (type) => (await events()).find((e) => e.type === type);
    const preview = (id) => call(`/history/${id}/restore`);
    const restore = async (id) => call(`/history/${id}/restore`, 'POST', { token: (await preview(id)).body.preview.token });
    return { code, cookie, call, add, cards, titles, now, edit, move, events, latest, preview, restore };
  }
  const payload = (id) => JSON.parse(app.db.prepare('SELECT payload FROM events WHERE id = ?').pluck().get(id));

  test('cards added land at their date, whatever order they came in, and nobody else’s key is written', async () => {
    const b = await setup();
    const one = await b.add('Undated one');
    await b.add('Old', 'played', '2025-03-01');
    await b.add('New', 'played', '2026-12-30');
    await b.add('Undated two');
    await b.add('Alpha', 'played', '2025-03-01');
    assert.deepEqual(await b.titles(), ['New', 'Alpha', 'Old', 'Undated one', 'Undated two']);
    assert.equal((await b.now(one)).position, one.position);
    const made = (await b.events()).find((e) => e.line.subject === 'Alpha');
    assert.equal(payload(made.id).card.index, 1, 'the log says where it showed');
  });

  test('a date added, changed and removed moves the card; its stored key stays', async () => {
    const b = await setup();
    await b.add('May', 'played', '2026-05-01');
    await b.add('July', 'played', '2026-07-01');
    const x = await b.add('Mover');
    await b.add('Last undated');
    for (const [goLive, order] of [
      ['2026-06-01', ['July', 'Mover', 'May', 'Last undated']],
      ['2026-08-01', ['Mover', 'July', 'May', 'Last undated']],
      [null, ['July', 'May', 'Mover', 'Last undated']],
    ]) {
      const r = await b.edit(x, { goLive });
      assert.equal(r.body.card.position, x.position);
      assert.deepEqual(await b.titles(), order);
    }
  });

  test('a move in goes to its date’s place whatever place was asked for; a move out goes where it was put', async () => {
    const b = await setup();
    const may = await b.add('May', 'played', '2026-05-01');
    await b.add('March', 'played', '2026-03-01');
    await b.add('None');
    const dated = await b.add('April', 'up_next', '2026-04-01');
    const undated = await b.add('Also none', 'up_next');
    await b.add('Queue', 'up_next');
    assert.equal((await b.move(dated, 'played', 0, null)).body.moved, true);
    assert.equal(payload((await b.latest('card.moved')).id).after.index, 1);
    await b.move(undated, 'played', 0, null);
    assert.deepEqual(await b.titles(), ['May', 'April', 'March', 'None', 'Also none']);
    await b.move(may, 'up_next', 1);
    await b.move(dated, 'up_next', 1);
    assert.deepEqual(await b.titles('up_next'), ['Queue', 'April', 'May']);
    assert.deepEqual(await b.titles(), ['March', 'None', 'Also none']);
  });

  test('nothing is reordered by hand inside Played, dated or not, and nothing is logged', async () => {
    const b = await setup();
    await b.add('May', 'played', '2026-05-01');
    const dated = await b.add('April', 'played', '2026-04-01');
    await b.add('None one');
    const undated = await b.add('None two');
    const count = (await b.events()).length;
    for (const card of [dated, undated]) {
      const r = await b.move(card, 'played', 0, null);
      assert.deepEqual([r.status, r.body.moved, r.body.card.position], [200, false, card.position]);
    }
    assert.deepEqual(await b.titles(), ['May', 'April', 'None one', 'None two']);
    assert.equal((await b.events()).length, count);
  });

  test('one order everywhere: the board, its pages, the client, the shared page, an app key and the MCP tools', async () => {
    const b = await setup();
    await b.add('None b');
    for (const [t, d] of [['Rust', '2026-05-01'], ['Dune', '2024-02-29'], ['ark', '2026-05-01'], ['Valheim', '2026-12-31']]) await b.add(t, 'played', d);
    await b.add('None a');
    await b.add('Later', 'up_next', '2025-01-01');
    await b.add('Newer', 'up_next', '2026-01-01');
    const want = ['Valheim', 'ark', 'Rust', 'Dune', 'None b', 'None a'];

    const all = await b.cards();
    assert.deepEqual(await b.titles(), want);
    assert.deepEqual(await b.titles('up_next'), ['Later', 'Newer'], 'the other lanes ignore dates');
    assert.deepEqual(sortLane('played', all.filter((c) => c.lane === 'played').reverse()).map((c) => c.title), want);

    const paged = [];
    for (let after = null; ; ) {
      const r = (await b.call(`/cards?limit=2${after ? `&after=${after}` : ''}`)).body;
      paged.push(...r.cards.map((c) => c.title));
      after = r.next;
      if (!after) break;
    }
    assert.deepEqual(paged, all.map((c) => c.title));

    const token = (await b.call('/share', 'POST', {})).body.share.token;
    const shared = (await app.request(`/api/shared/${token}`)).body;
    assert.deepEqual(shared.lanes[2].cards.map((c) => c.title), want);
    assert.ok(!('position' in shared.lanes[2].cards[0]), 'viewers still get no keys');

    const { secret } = (await b.call('/keys', 'POST', { name: 'App', permission: 'move' })).body;
    const headers = { authorization: `Bearer ${secret}` };
    const keyed = (await app.request('/api/app/board', { headers })).body.lanes[2].cards;
    assert.deepEqual(keyed.map((c) => [c.title, c.position]), want.map((t, i) => [t, i + 1]));

    const ctx = { db: app.db };
    const mcp = getBoard.resolve({ code: b.code }, ctx).lanes[2].cards;
    assert.deepEqual(mcp.map((c) => [c.title, c.position]), want.map((t, i) => [t, i + 1]));
    want.forEach((t, i) => assert.equal(getCard.resolve({ code: b.code, card: t }, ctx).card.position, i + 1));

    // An app key's move in: asked for the top, placed by its date, and told where.
    const later = all.find((c) => c.title === 'Later');
    const asApp = (body) => app.request(`/api/app/cards/${later.id}/move`, { method: 'POST', headers, body });
    const moved = (await asApp({ lane: 'played', position: 1 })).body;
    assert.deepEqual([moved.moved, moved.card.lane, moved.card.position], [true, 'played', 4]);
    assert.equal((await asApp({ lane: 'played', position: 1 })).body.moved, false);
    assert.equal((await asApp({ lane: 'up_next', position: 1 })).body.card.position, 1);
  });

  test('live: a date change tells every viewer enough to move the card at once; the shared page hears too', async () => {
    const b = await setup();
    await b.add('May', 'played', '2026-05-01');
    const x = await b.add('Mover');
    const head = (await b.call('/cards')).body.head;
    const token = (await b.call('/share', 'POST', {})).body.share.token;
    const stream = await openStream(app, b.code, { since: head, cookie: b.cookie });
    const viewer = await openStream(app, b.code, { path: `/api/shared/${token}/live`, tab: null });
    while ((await stream.event()).event !== 'ready');
    assert.equal((await viewer.event()).event, 'ready');
    const shown = await b.cards();
    await b.edit(x, { goLive: '2026-06-01' });
    const m = (await stream.event()).data;
    const after = shown.map((c) => (c.id === m.card.id ? m.card : c));
    assert.deepEqual(sortLane('played', after).map((c) => c.title), ['Mover', 'May']);
    assert.equal((await viewer.event()).event, 'changed');
    assert.deepEqual((await app.request(`/api/shared/${token}`)).body.lanes[2].cards.map((c) => c.title), ['Mover', 'May']);
    stream.close();
    viewer.close();
  });

  test('restoring a date puts the card where the rule says, and the confirmation says where', async () => {
    const b = await setup();
    await b.add('May', 'played', '2026-05-01');
    const x = await b.add('Mover', 'played', '2026-06-01');
    await b.edit(x, { goLive: '2026-01-01' });
    const e = await b.latest('card.detail_edited');
    assert.match(e.line.verb + e.line.detail, /edited · go-live date/);
    assert.deepEqual((await b.preview(e.id)).body.preview.notes, ['Played sorts by date, so Mover goes 1st.']);
    assert.equal((await b.restore(e.id)).status, 200);
    assert.deepEqual(await b.titles(), ['Mover', 'May']);
  });

  test('restoring a move out of Played, and a delete, puts the card back by its date as it is now', async () => {
    const b = await setup();
    const x = await b.add('Mover', 'played', '2026-06-01');
    await b.add('May', 'played', '2026-05-01');
    await b.move(x, 'up_next', 0);
    const out = await b.latest('card.moved');
    await b.edit(x, { goLive: '2026-04-01' });
    const p = (await b.preview(out.id)).body.preview;
    assert.equal(p.text, 'Puts it back in Played, in date order.');
    assert.deepEqual(p.notes, ['Played sorts by date, so Mover goes 2nd.']);
    assert.equal((await b.restore(out.id)).status, 200);
    assert.deepEqual(await b.titles(), ['May', 'Mover']);
    assert.equal((await b.latest('card.moved')).line.detail, ' back to Played, 2nd');

    const gone = await b.now(x);
    await b.call(`/cards/${x.id}`, 'DELETE', { version: gone.version });
    await b.add('February', 'played', '2026-02-01');
    await b.add('March', 'played', '2026-05-02');
    await b.restore((await b.latest('card.deleted')).id);
    assert.deepEqual(await b.titles(), ['March', 'May', 'Mover', 'February']);
  });

  test('an undated card restored to Played goes back among the undated where it was', async () => {
    const b = await setup();
    const a = await b.add('First');
    await b.add('Second');
    await b.move(a, 'up_next', 0);
    await b.restore((await b.latest('card.moved')).id);
    assert.deepEqual(await b.titles(), ['First', 'Second']);
  });

  test('an old reorder inside Played can’t be restored, and says why', async () => {
    const b = await setup();
    const a = await b.add('First');
    const id = app.db.prepare('SELECT id FROM boards WHERE code = ?').pluck().get(b.code);
    const at = { lane: 'played', position: a.position, index: 0 };
    const old = app.db
      .prepare("INSERT INTO events (board_id, type, actor, payload, created_at) VALUES (?, 'card.moved', 'Path', ?, '2026-10-20T00:00:00.000Z')")
      .run(id, JSON.stringify({ cardId: a.id, before: { ...at, position: 'z', index: 3 }, after: at })).lastInsertRowid;
    const line = (await b.events()).find((e) => e.id === Number(old)).line;
    assert.equal(line.detail, ' · Played, 4th → 1st', 'what happened then still reads as it did');
    assert.deepEqual((await b.preview(old)).body, { code: 'nothing_to_restore', error: 'First is already in Played, which sorts by date.' });
  });
});

describe('the year on a date, around New Year', () => {
  test('left out for this year, shown for any other, by the viewer’s own day', () => {
    assert.equal(formatShort('2026-12-31', '2026-12-31'), 'Thu 31 Dec');
    assert.equal(formatShort('2026-12-31', '2027-01-01'), 'Thu 31 Dec 2026');
    assert.equal(formatShort('2027-01-01', '2026-12-31'), 'Fri 1 Jan 2027');
    assert.equal(formatShort('2027-01-01', '2027-01-01'), 'Fri 1 Jan');
  });
  test('a page left open turns over at the viewer’s midnight', () => {
    const before = new Date(2026, 11, 31, 23, 59, 30);
    assert.equal(msToMidnight(before), 30_000);
    assert.equal(todayString(before), '2026-12-31');
    assert.equal(todayString(new Date(before.getTime() + msToMidnight(before))), '2027-01-01');
  });
});

test('getting around by keyboard: Tab anywhere and keys outside fields, not typing or shortcuts', () => {
  const field = { matches: () => true };
  const page = { matches: () => false };
  assert.ok(isNavigating({ key: 'Tab', target: field }));
  assert.ok(isNavigating({ key: 'ArrowDown', target: page }));
  assert.ok(!isNavigating({ key: 'Enter', target: field }));
  assert.ok(!isNavigating({ key: 'r', ctrlKey: true, target: page }));
  assert.ok(!isNavigating({ key: 'Shift', target: page }));
});
