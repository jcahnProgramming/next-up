import { HEARTBEAT_MS, LIVE_LIMITS } from '../live/hub.js';
import { shareLinks } from './links.js';
import { sharedView } from './view.js';

/**
 * Live updates for shared pages, over Server-Sent Events. A viewer is never sent a change, only that there was one;
 * the page then loads the safe answer again (share/public.js). Every message a viewer can get, in full:
 *
 *   event: ready    data: {}   listening (load once more: something may have changed while connecting)
 *   event: changed  data: {}   what viewers can see is different now
 *   event: ended    data: {}   the link stopped working (replaced, switched off, or its board is being deleted); the
 *                              stream ends
 *   ": hb"                     a heartbeat, as on a board's own stream
 *
 * `changed` goes out only when sharedView's answer differs from the last one, so it never gives away that something a
 * viewer can't see happened (server info edited, one player swapped for another, a password changed).
 *
 * Separate from the boards' hub (live/hub.js) and counted separately, so any number of viewers can't take the places
 * of people editing. That hub calls notify(boardId) after every write.
 */
export function createViewerHub({ db, heartbeatMs = HEARTBEAT_MS, limits = LIVE_LIMITS }) {
  const links = shareLinks(db);
  const boards = new Map(); // boardId → { id, seen: the answer viewers last had, as JSON, streams: Set }
  const networks = new Map(); // network → open streams
  let total = 0;
  let timer = null;

  const viewNow = (boardId) => JSON.stringify(sharedView(db(), boardId));

  /** Opens a stream for a link share/links.js find() accepted. False, writing nothing, if there's no room. */
  function open({ req, res, link, network }) {
    const { boardId, hash } = link;
    if (total >= limits.total || (networks.get(network) ?? 0) >= limits.perNetwork) return false;
    if ((boards.get(boardId)?.streams.size ?? 0) >= limits.perBoard) return false;
    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    });
    res.flushHeaders();
    req.socket.setNoDelay(true);
    req.socket.setKeepAlive(true, heartbeatMs);

    const s = { res, network, boardId, hash, open: true };
    let ch = boards.get(boardId);
    if (!ch) boards.set(boardId, (ch = { id: boardId, seen: viewNow(boardId), streams: new Set() }));
    ch.streams.add(s);
    networks.set(network, (networks.get(network) ?? 0) + 1);
    total++;
    timer ??= setInterval(beat, heartbeatMs);
    timer.unref?.();
    res.on('close', () => drop(s));
    res.on('error', () => drop(s));
    send(s, 'ready');
    return true;
  }

  function drop(s) {
    if (!s.open) return;
    s.open = false;
    const ch = boards.get(s.boardId);
    ch?.streams.delete(s);
    if (ch?.streams.size === 0) boards.delete(s.boardId);
    const n = (networks.get(s.network) ?? 1) - 1;
    if (n > 0) networks.set(s.network, n);
    else networks.delete(s.network);
    total--;
    if (total === 0) {
      clearInterval(timer);
      timer = null;
    }
    if (!s.res.writableEnded) s.res.end();
  }

  function write(s, text) {
    if (!s.open) return;
    try {
      s.res.write(text);
    } catch {
      drop(s);
    }
  }
  const send = (s, event) => write(s, `event: ${event}\ndata: {}\n\n`);

  /** Something was written on this board: end the streams whose link no longer works, and signal the rest if it shows. */
  function notify(boardId) {
    const ch = boards.get(boardId);
    if (!ch) return;
    const active = links.activeHash(boardId);
    for (const s of [...ch.streams]) {
      if (s.hash === active) continue;
      send(s, 'ended');
      drop(s);
    }
    if (ch.streams.size === 0) return;
    const now = viewNow(boardId);
    if (now === ch.seen) return;
    ch.seen = now;
    for (const s of [...ch.streams]) send(s, 'changed');
  }

  function beat() {
    for (const ch of [...boards.values()]) {
      notify(ch.id);
      for (const s of [...ch.streams]) write(s, ': hb\n\n');
    }
  }

  return {
    open,
    notify,
    stats: () => ({ streams: total, boards: boards.size, networks: networks.size, timer: timer !== null }),
    /** Ends every stream (shutdown). Viewers reconnect to the next process. */
    close() {
      for (const ch of [...boards.values()]) for (const s of [...ch.streams]) drop(s);
    },
  };
}
