import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useParams } from 'react-router-dom';
import '../boards/boards.css';
import { Countdown } from '../boards/states.jsx';
import { EMPTY, Skeleton, formatTime } from '../cards/Board.jsx';
import { CardFace, CardPill, LaneNote } from '../cards/Card.jsx';
import { GoLive, PlayersIcon } from '../cards/CardDetail.jsx';
import '../cards/board.css';
import { CloseIcon, ClockIcon, WarningIcon } from '../chrome/icons.jsx';
import { Overlay } from '../chrome/Overlay.jsx';
import { focusMainHeading } from '../chrome/scrollMemory.js';
import { useTopbarBoard } from '../chrome/topbar.jsx';
import { OfflineIcon } from '../live/Live.jsx';
import { connectLive } from '../live/connection.js';
import { loadShared, sharedLiveUrl } from '../share/api.js';
import '../share/share.css';

/**
 * /s/<token>: a board through its share link, view only. It knows nothing but the safe answer (server/share/view.js)
 * and shows all of it: no code, no editing, no dragging, no sign-up, no history. The live signal says only that
 * something changed; the page then loads the answer again.
 *
 * A link that doesn't work, for whatever reason, is one plain page. If it stops working while open, the page says so
 * at once. Theme and the rest of Settings work as anywhere (with no "This board": there isn't one here).
 */
export function SharedPage() {
  const token = useParams()['*'];
  return <Shared key={token} token={token} />;
}

function Shared({ token }) {
  const [state, setState] = useState({ kind: 'loading' }); // loading | ok { view, at } | gone | limited | error
  const [behind, setBehind] = useState(false); // a reload failed: what's shown is out of date, even with the stream up
  const [live, setLive] = useState({ status: 'connecting', why: null, since: null });
  const [open, setOpen] = useState(null); // the open card: { lane, index, card }
  const conn = useRef(null);
  const mounted = useRef(false);
  const loading = useRef(null); // null | 'once' | 'again' (something changed while it was loading)

  const load = useCallback(async () => {
    if (loading.current) {
      loading.current = 'again';
      return;
    }
    let r;
    do {
      loading.current = 'once';
      r = await loadShared(token);
      if (!mounted.current) break;
      setBehind(r.kind === 'error' || r.kind === 'limited');
      setState((s) => {
        if (r.kind === 'ok') return { kind: 'ok', view: r.view, at: new Date() };
        if (r.kind === 'gone') return r;
        return s.kind === 'ok' ? s : r; // keep showing the board as it was, and say how old it is
      });
    } while (loading.current === 'again');
    loading.current = null;
  }, [token]);

  useEffect(() => {
    mounted.current = true;
    load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

  // The signal, once there's a board to keep up to date.
  const shown = state.kind === 'ok';
  useEffect(() => {
    if (!shown) return undefined;
    const c = connectLive({
      url: sharedLiveUrl(token),
      since: 0,
      onStatus: setLive,
      onSignal: load,
      onGone: () => setState({ kind: 'gone' }),
    });
    conn.current = c;
    const now = () => c.retry();
    const back = () => {
      if (!document.hidden) c.check();
    };
    window.addEventListener('online', now);
    window.addEventListener('offline', now);
    document.addEventListener('visibilitychange', back);
    window.addEventListener('pageshow', back);
    return () => {
      window.removeEventListener('online', now);
      window.removeEventListener('offline', now);
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('pageshow', back);
      c.close();
      conn.current = null;
    };
  }, [shown, token, load]);

  // Whatever had focus may have gone with the board (an open card, Retry): the new heading takes it.
  useEffect(() => {
    if (state.kind !== 'loading' && (!document.activeElement || document.activeElement === document.body)) focusMainHeading(document);
  }, [state.kind]);

  const status = behind && live.status === 'live' ? 'behind' : live.status;
  const since = status === 'live' || status === 'connecting' ? null : (state.at ?? null);
  const pill = useMemo(() => (shown ? { status, since: since?.getTime() ?? null } : undefined), [shown, status, since]);
  useTopbarBoard({ shared: true, live: pill });

  const retry = () => {
    if (live.status === 'live') load();
    else conn.current?.retry();
  };
  const again = () => {
    setState({ kind: 'loading' });
    load();
  };

  if (state.kind === 'loading') {
    return (
      <div className="board">
        <h1 className="sr-only">Opening a shared board, view only</h1>
        <Skeleton />
      </div>
    );
  }
  if (state.kind === 'gone') return <LinkGone onRetry={again} />;
  if (state.kind !== 'ok') return <CouldntOpen state={state} onRetry={again} />;

  const { view } = state;
  const openNow = open && follow(view, open);
  return (
    <div className="board">
      <div className="shared-head">
        <h1 className="shared-title display">{view.title}</h1>
        <p className="shared-note">View only: you can see what’s planned, but not change it.</p>
      </div>
      {since && (
        <div className={`banner ${status === 'reconnecting' ? 'banner-warn' : 'banner-err'} board-banner`} role="status">
          {status === 'reconnecting' ? <span className="spin" aria-hidden="true" /> : status === 'offline' ? <OfflineIcon /> : <WarningIcon />}
          <span className="banner-text">
            <b>{LEAD[status]}</b> Showing the board as it was at {formatTime(state.at)}. It will catch up when we reconnect.
          </span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={retry}>
            Retry
          </button>
        </div>
      )}
      <div className={`lanes${since ? ' is-stale' : ''}`}>
        {view.lanes.map((lane) => (
          <SharedLane key={lane.id} lane={lane} onOpen={(index) => setOpen({ lane: lane.id, index, card: lane.cards[index] })} />
        ))}
      </div>
      {open && <SharedCard open={openNow ?? open} gone={!openNow} onClose={() => setOpen(null)} />}
    </div>
  );
}

const LEAD = { reconnecting: 'Reconnecting…', offline: 'You’re offline.', down: 'Not connected.', behind: 'Couldn’t refresh the board.' };

// The board's lane (cards/Board.jsx) with nothing to change in it.
function SharedLane({ lane, onOpen }) {
  const headId = `lane-${lane.id}`;
  const n = lane.cards.length;
  return (
    <section className="lane glass-1" aria-labelledby={headId}>
      <div className="lane-head">
        <span className={`lane-dot ld-${lane.id}`} aria-hidden="true" />
        <h2 id={headId} className="lane-name">
          {lane.name}
        </h2>
        <span className="lane-n" aria-label={n === 1 ? '1 game' : `${n} games`}>
          {n}
        </span>
        <LaneNote lane={lane.id} count={n} />
      </div>
      {n === 0 ? (
        <div className="lane-empty">{EMPTY[lane.id]}</div>
      ) : (
        <ol className="lane-cards">
          {lane.cards.map((card, i) => (
            <li key={i}>
              <CardPill card={card} onOpen={() => onOpen(i)} />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function SharedCard({ open: { card, lane, laneName }, gone, onClose }) {
  const titleId = useId();
  const n = card.playerCount;
  return (
    <Overlay kind="side" labelledBy={titleId} onClose={onClose} className="card-panel shared-card">
      <div className="panel-hero">
        <CardFace card={card} header titleAs="h2" titleId={titleId}>
          {laneName && (
            <span className="card-chips">
              <span className="card-chip">
                <span className={`lane-dot ld-${lane}`} aria-hidden="true" />
                {laneName}
              </span>
            </span>
          )}
        </CardFace>
        <div className="panel-hero-actions">
          <button type="button" className="icon-btn hero-btn" onClick={onClose} aria-label="Close" title="Close">
            <CloseIcon />
          </button>
        </div>
      </div>
      <div className="sheet-body card-detail">
        {gone ? (
          <div className="banner banner-warn" role="alert">
            <WarningIcon />
            <span className="banner-text">
              <b>This card has been renamed or removed.</b> Close it to see the board as it is now.
            </span>
          </div>
        ) : (
          <>
            <GoLive value={card.goLive} />
            <section className="detail-section" aria-labelledby="detail-signups">
              <h3 id="detail-signups" className="section-label">
                <PlayersIcon />
                Sign-ups
              </h3>
              {n > 0 ? (
                <span className="signups">{n === 1 ? '1 player' : `${n} players`}</span>
              ) : (
                <div className="golive">
                  <span className="badge badge-unset">Nobody yet</span>
                </div>
              )}
            </section>
          </>
        )}
      </div>
      <div className="sheet-foot">
        <span className="sheet-foot-note">View only</span>
      </div>
    </Overlay>
  );
}

/**
 * The open card in a newer answer. Viewers get no card ids, so it's the card of the same name, the nearest to where it
 * was if there are several (its own lane first). Null when there's none.
 */
function follow(view, { lane, index, card }) {
  let best = null;
  for (const l of view.lanes) {
    l.cards.forEach((c, i) => {
      if (c.title !== card.title) return;
      const far = (l.id === lane ? 0 : 1000) + Math.abs(i - index);
      if (!best || far < best.far) best = { far, lane: l.id, laneName: l.name, index: i, card: c };
    });
  }
  return best;
}

function LinkGone({ onRetry }) {
  return (
    <div className="board-center">
      <section className="access-sheet glass-2" role="alert">
        <span className="icon-circle ic-neutral">
          <WarningIcon />
        </span>
        <h1 className="display access-title">This link doesn’t work any more</h1>
        <p className="access-text">Ask whoever sent it to you for a new one.</p>
        <div className="access-actions">
          <button type="button" className="btn btn-secondary" onClick={onRetry}>
            Check again
          </button>
        </div>
      </section>
    </div>
  );
}

function CouldntOpen({ state, onRetry }) {
  if (state.kind === 'limited') {
    return (
      <div className="board-center">
        <section className="access-sheet glass-2" role="alert">
          <span className="icon-circle ic-warn">
            <ClockIcon />
          </span>
          <h1 className="display access-title">Too many tries for now</h1>
          <p className="access-text">Your network has opened a lot of links that don’t work. Try this one again in a few minutes.</p>
          <Countdown retryAfter={state.retryAfter} onDone={onRetry} />
        </section>
      </div>
    );
  }
  return (
    <div className="board-center">
      <section className="st-error board-error" role="alert">
        <span className="icon-circle icon-circle-sm ic-err">
          <WarningIcon />
        </span>
        <h1 className="display access-title">{state.offline ? 'You’re offline' : 'Couldn’t load this board'}</h1>
        <p className="access-text">{state.offline ? 'Shared boards need a connection to open.' : 'Next Up didn’t answer. The link itself may be fine.'}</p>
        <div className="access-actions">
          <button type="button" className="btn btn-primary" onClick={onRetry}>
            Retry
          </button>
        </div>
      </section>
    </div>
  );
}
