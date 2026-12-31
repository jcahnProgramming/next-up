import { existsSync } from 'node:fs';
import { join } from 'node:path';
import express from 'express';
import { createBoardsRouter } from './boards/routes.js';
import { sweepRetired } from './boards/retire.js';
import { config } from './core/config.js';
import { getDb } from './core/db.js';
import { createErrorHandler } from './core/errors.js';
import { securityHeaders } from './core/headers.js';
import { createNetworkResolver } from './core/network.js';
import { createLimits } from './core/rateLimit.js';
import { createAppRouter } from './keys/api.js';
import { createLiveHub } from './live/hub.js';
import { createViewerHub } from './share/hub.js';
import { createSharedRouter, notIndexed } from './share/public.js';
import { APP_VERSION } from './core/version.js';

/**
 * The web app (API + built client), without listening. index.js starts it; tests build it in-process with their own
 * database, clock, limits and board cap.
 *
 * @param {object} [opts]
 * @param {() => import('better-sqlite3').Database} [opts.db] the connection (default: the shared file, opened on first use)
 * @param {() => number} [opts.now] the clock the rate limits run on
 * @param {number} [opts.maxBoards]
 * @param {string} [opts.trustedProxies] see core/network.js (default: TRUSTED_PROXIES)
 * @param {Function} [opts.onHeader] told where each CF-Connecting-IP arrived from (index.js logs it: core/network.js)
 * @param {object} [opts.live] live sync options for live/hub.js ({ heartbeatMs, limits, replayMax }); the hub is
 *   app.locals.live (index.js closes its streams on shutdown). app.locals.sweep() purges retired boards past their 24 h
 */
export function createApp({ db = getDb, now = Date.now, maxBoards, trustedProxies, onHeader, live: liveOpts = {} } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders);
  app.use(express.json({ limit: '100kb' }));

  // One set of limits per app: the password limiter is the single counter every password check shares.
  const limits = createLimits({ now });
  const networkOf = createNetworkResolver({ trustedProxies, onHeader });
  // Live sync: the board streams, in this process (no broker; one web container writes every change).
  // The shared pages' viewers have a hub of their own, told of every write the boards' hub is, which sends them only
  // "something changed" (share/hub.js).
  const viewers = createViewerHub({ db, ...liveOpts });
  const live = createLiveHub({ db, now, ...liveOpts, onNotify: viewers.notify });
  app.locals.live = live;
  app.locals.viewers = viewers;
  // Purges boards past their 24 hours of deleting (boards/retire.js), and ends their live streams. index.js runs it
  // every SWEEP_MS; tests call it with their clock moved on. Returns the purged board ids.
  app.locals.sweep = () => {
    const purged = sweepRetired(db(), now());
    for (const id of purged) live.notify(id);
    return purged;
  };

  // The deploy probes this (and checks the version against CHANGELOG.json), as do the container healthcheck and
  // anyone curious. It says nothing but status and version: the app is public.
  app.get('/health', (req, res) => res.json({ status: 'ok', service: 'web', version: APP_VERSION }));
  // Board answers are per browser and some depend on a cookie: never cached by a browser or anything in between.
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });
  app.use('/api/boards', createBoardsRouter({ db, limits, networkOf, live, now, maxBoards }));
  // Outside /api/boards on purpose: neither takes a board code or a browser's access, and neither can reach a route
  // that does. /api/shared is a share link's view-only answer; /api/app is for app keys.
  app.use('/api/shared', createSharedRouter({ db, limits, networkOf, viewers }));
  app.use('/api/app', createAppRouter({ db, limits, networkOf, live, now }));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // A shared page (/s/<token>): never indexed or kept. Its HTML is the same for every link, working or not, and says
  // only "Next Up", so a link preview shows nothing about the board.
  app.use('/s', notIndexed);

  // Serve the built client (production / Docker). In dev, Vite serves it instead.
  if (existsSync(config.clientDist)) {
    // Vite names everything in assets/ by its content hash: a changed file gets a new name, so these never go stale.
    // index.html and theme-boot.js keep the default (revalidated every load), so a deploy shows at once.
    app.use('/assets', express.static(join(config.clientDist, 'assets'), { immutable: true, maxAge: '365d', fallthrough: false }));
    app.use('/s', (req, res, next) =>
      req.method === 'GET' || req.method === 'HEAD' ? res.sendFile(join(config.clientDist, 'index.html')) : next(),
    );
    app.use(express.static(config.clientDist));
    app.get('/{*splat}', (req, res) => res.sendFile(join(config.clientDist, 'index.html')));
  }

  app.use(createErrorHandler('web'));
  return app;
}
