import { isDated, orderNote } from '../../../server/core/laneOrder.js';
import { formatDate, formatShort } from './dates.js';
import { initials, markBroken, useLogo } from './logos.js';
import { useToday } from './useToday.js';

/**
 * A card (design/v1 Card-Anatomy, Card-States): a wide pill with the game's logo behind a scrim, or, with no logo,
 * a solid fill from the theme's --card-fb-* tokens with the name and a monogram disc.
 *
 * In a lane it is role="button" tabindex="0" (it holds block layout, which <button> may not): click or Enter opens
 * its panel; dragging it, a long press on a touch screen, or Space then arrows moves it (useCardDrag.js, given as
 * `dnd`; `describedBy` points at the instructions). Nothing clickable sits inside it yet; anything that ever does
 * must sit above this whole-card target (CLAUDE.md, "Bugs that cost us").
 *
 * `flash` (Card-States "changed by someone else") rings it for a moment; the name tag sits beside it in the lane.
 *
 * Its badges (Card-States): the go-live date when one is set, and how many players are signed up when anyone is.
 * Neither shows when there's nothing to say.
 */
export function CardPill({ card, onOpen, dnd, lifted = false, describedBy, flash = null }) {
  const onKeyDown = (e) => {
    if (dnd?.onKeyDown(e, card)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      onOpen(card);
    }
  };
  return (
    <CardFace
      card={card}
      // flash: someone else just changed it (live/live.css); its two names restart the ring for each new change.
      className={lifted ? 'is-lifted' : flash ? `is-flash is-flash-${flash.n % 2}` : ''}
      role="button"
      tabIndex={0}
      aria-haspopup="dialog"
      aria-describedby={describedBy}
      onClick={() => onOpen(card)}
      onKeyDown={onKeyDown}
      onPointerDown={dnd ? (e) => dnd.onPointerDown(e, card) : undefined}
      data-card-id={card.id}
    >
      <CardBadges card={card} />
    </CardFace>
  );
}

function CardBadges({ card }) {
  const today = useToday();
  const players = card.playerCount ?? 0;
  if (!card.goLive && players === 0) return null;
  const [weekday, ...date] = formatShort(card.goLive, today).split(' ');
  return (
    <span className="card-chips">
      {card.goLive && (
        <span className="card-chip">
          <span className="sr-only">Go-live date </span>
          <time dateTime={card.goLive} title={formatDate(card.goLive)}>
            <span className="chip-dow">{weekday} </span>
            {date.join(' ')}
          </time>
        </span>
      )}
      {players > 0 && (
        <span className="card-chip">
          <PersonIcon />
          {players}
          <span className="sr-only">{players === 1 ? ' player' : ' players'}</span>
        </span>
      )}
    </span>
  );
}

function PersonIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21a8 8 0 0 1 16 0" />
    </svg>
  );
}

/** What a lane's header says about its order ("Newest first"); nothing for a lane people order, or an empty one. */
export function LaneNote({ lane, count }) {
  if (!isDated(lane) || count === 0) return null;
  return <span className="lane-note">{orderNote(lane)}</span>;
}

// Long names wrap in smaller type, so they stay out of the logo's lettering (board.css .card-title).
const sizeOf = (title) => {
  const n = [...title].length;
  return n > 40 ? ' is-longest' : n > 16 ? ' is-long' : '';
};

/**
 * The card's look, without behaviour: the lane pill, or (with `header`) the larger one heading its panel. The name may
 * be cut short on a pill; all of it is in the tooltip, for screen readers, and in the panel's header.
 */
export function CardFace({ card, header = false, titleAs: Title = 'span', titleId, children, className = '', ...rest }) {
  const logo = useLogo(card.logo);
  return (
    <div className={`card${logo ? '' : ' is-fb'}${header ? ' card-header' : ''} ${className}`} {...rest}>
      {logo ? (
        <>
          <img className="card-art" src={logo.url} alt="" draggable="false" onError={() => markBroken(logo.url)} />
          <div className="card-scrim" />
        </>
      ) : (
        <span className="fb-mark" aria-hidden="true">
          {initials(card.title)}
        </span>
      )}
      <div className="card-body">
        <Title className={`card-title${sizeOf(card.title)}`} id={titleId} title={card.title}>
          {card.title}
        </Title>
        {children}
      </div>
    </div>
  );
}

/** The small pill in the logo dropdown and field (design/v1 .lcb-thumb): the logo, or the no-logo fill. */
export function LogoThumb({ logoId, title }) {
  const logo = useLogo(logoId);
  if (!logo) {
    return (
      <span className="lcb-thumb is-fb" aria-hidden="true">
        {initials(title)}
      </span>
    );
  }
  return (
    <span className="lcb-thumb" aria-hidden="true">
      <img src={logo.url} alt="" draggable="false" onError={() => markBroken(logo.url)} />
    </span>
  );
}
