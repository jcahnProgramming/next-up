import { shareLinks } from './links.js';
import { sharedView } from './view.js';

/**
 * /api/shared/<token>: what someone holding a share link gets. View only, and nothing here can lead anywhere else: it
 * reads no cookie, sets none, and takes no board code.
 *
 *   GET /<token>        the board as viewers may see it (share/view.js sharedView)
 *   GET /<token>/live   "something changed" signals (share/hub.js)
 *
 * A link that is wrong, old, switched off, malformed, or for a board being deleted gets one answer, the same every
 * time (404 link_gone), and counts against the network's limit. Past the limit every link, working or not, answers
 * 429: a guess is never checked for free. Anything but reading is refused before the token is looked at.
 */
export function createSharedRouter({ db, limits, networkOf, viewers }) {
  const links = shareLinks(db);
  // One handler reading the path itself, rather than routes with :token: Express would answer a token it can't decode
  // ("%zz") with an error of its own, which wouldn't be the same answer.
  return function shared(req, res) {
    notIndexed(req, res);
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return res.status(405).set('Allow', 'GET, HEAD').json({ error: 'A share link is view only.', code: 'view_only' });
    }
    const network = networkOf(req);
    const room = limits.badLinks.check(network);
    if (!room.ok) {
      const retryAfter = Math.ceil(room.retryAfterMs / 1000);
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({ error: 'Too many links that don’t work from your network. Try again soon.', code: 'too_many_links', retryAfter });
    }
    const [, token, stream] = /^\/([^/]*)(\/live)?$/.exec(req.path) ?? [];
    const link = token ? links.find(token) : null;
    if (!link) {
      limits.badLinks.take(network);
      return res.status(404).json({ error: 'This link doesn’t work any more.', code: 'link_gone' });
    }
    if (!stream) return res.json(sharedView(db(), link.boardId));
    if (req.method === 'HEAD') return res.status(200).end();
    if (viewers.open({ req, res, link, network })) return undefined;
    res.set('Retry-After', '30');
    return res.status(429).json({ error: 'Too many live connections right now. Next Up will keep trying.', code: 'too_many_streams', retryAfter: 30 });
  };
}

/** Neither the page nor its answers are ever indexed, cached or kept. */
export function notIndexed(req, res, next) {
  res.set({ 'X-Robots-Tag': 'noindex, nofollow, noarchive', 'Cache-Control': 'no-store' });
  next?.();
}
