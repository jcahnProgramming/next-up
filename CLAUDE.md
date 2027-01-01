# Next Up

A game-planning kanban for the WoW guild Post Nerf Clarity, at https://nextup.postnerfclarity.com. Built for Path and
the guild. Stack, structure and deploy are copied from the owner's home-dashboard project; when in doubt, do it the way it does.

**Hard boundary: PUBLIC on the internet** through a Cloudflare tunnel. **No user accounts, ever**: no
login, no sign-up, no user table, no email, no OAuth. The board code is the access key, plus the board's password if
it has one.

---

## What Next Up is (the agreed spec: complete since 0.9.0, released as 1.0.0 once it was in real use; share links and app keys added in 1.1.0)

- The front page has one box: type a code to open that board, or create it if it doesn't exist.
- A board has three lanes: **Up Next**, **Now Playing**, **Played**. Cards drag between and within lanes,
  except within Played, which keeps itself in date order, newest first.
- A card is a wide, short rounded pill with a game logo from `logos/` as its background (a solid theme-coloured fill
  with the game name when it has no logo). Clicking it opens a panel with a go-live date, a free-form server info
  field, and a player sign-up list (+ Add Player).
- **Optional per-board password, chosen at creation only.** Without one, the board is fully open to anyone with the
  code, for life. With one, someone without the password sees only a lock screen; it can be changed later but never
  removed.
- **A board can be shared to look at** through a view-only link, and **opened to another app** with an app key. Each
  gives a short, fixed list of fields and nothing else (see "Share links and app keys").
- **Boards can be retired** (deleted) by anyone who can edit them; restorable for 24 hours, then purged.
- **Every change is logged** against the per-browser display name. Card edits, deletes and moves can be restored;
  password changes are logged but never restorable.
- Boards update live for everyone viewing.
- A Settings page: theme, display name, and "This board" (change password, delete board).
- Read-only MCP server. Apple glass styling with five themes.

**The UI is designed in `design/v1/`** (exported from the Claude Design canvas; see its `README.md`). It is the
source of truth for every screen: read the relevant artboards before building one.

Never build a stub that pretends part of this works. Until a piece ships, its page says "coming soon" plainly.

## Access model and abuse limits

- **The board code is the key; a password, if set, is a second one.** Treat codes as secrets in logs: never log a
  code that was tried, right or wrong.
- **Board passwords are optional.** A board without a password is fully open to anyone with the code: viewing and
  editing, sign-ups included.
- **A board with a password shows nothing but a lock screen** to someone without it: no board name beyond the code
  they typed, no cards, counts or logos, and no API response that leaks them. The one view-only way in is the
  board's share link, which someone who can edit the board has to make; the lock screen never mentions it.
- **Unlocking is remembered per browser.** A lock button on the code chip in the top bar forgets it; it appears only
  on a password board unlocked in this browser. When a board's password changes, browsers holding the old one land on
  a "the board's password changed" lock screen, not a generic error.
- **A password can only be set when the board is created.** An open board can never gain one later. A password
  board's password can be **changed** (current password required) but **never removed**: a locked board stays locked
  for life. The database enforces all three (triggers in `server/core/schema.js`), not just the app.
- **Changing it** (`POST /api/boards/:code/password { current, password }`, Settings) checks the current password on
  the shared wrong-password counter, refuses a new one equal to the current, raises `password_version`, gives THIS
  browser a fresh grant at the new version, and logs `board.password_changed` (who and when, nothing else). Every
  other grant is then stale, and the write's live notify ends every open stream still on the old version with
  `locked { reason: 'password_changed' }` at once. A page told that looks the board up again first: another tab of the
  browser that made the change holds the fresh cookie and simply reopens (`client/src/pages/BoardPage.jsx`).
- **Rate limits are per network** (per client IP; IPv6 per /64), in memory (`server/core/rateLimit.js`): a restart
  forgets them. Behind the tunnel the client's address is Cloudflare's `CF-Connecting-IP` header
  (`server/core/network.js`); never rate-limit everyone as one IP by accident (every tunnel request shares
  cloudflared's socket address). Requests without the header (the LAN port, dev) are keyed by their socket address.
  The header can't be forged from the internet (Cloudflare's edge sets it), but a LAN device talking to port 3230
  directly can send its own. Setting `TRUSTED_PROXIES` in `.env` (cloudflared's address as the container sees it)
  makes the app honour the header only from there; until it is set, the header is honoured from any connection.
  It is set on the live server (the value and how it was measured are in the owner's private ops notes, never here).
  Docker can number its networks in 172.16–31.x or 192.168.x, so measure, never assume. The web app logs each
  connection address the header arrives from, once, and whether it was honoured (never the header's value): that is
  how the value is found, and how a wrong one shows (`IGNORED` on the tunnel's address means every visitor shares one
  limit).
  - Unknown codes: **30 per network per 15 minutes**. Every creation attempt counts too (otherwise "that code is
    taken" would be an unlimited oracle). While a network is limited, every lookup answers "too many tries" except
    for boards this browser has opened before (it holds their access cookie): "locked" would still say "exists".
  - Wrong passwords: **10 per network per 15 minutes**, **one shared counter** (`limits.passwords`, one per app)
    covering every board, the lock screen and Settings' current-password checks: failing in one place counts against
    the other. Each attempt claims its slot before hashing (so parallel guesses can't slip past) and only a right
    password gives its own slot back; success never resets the count.
  - Bad share links (`limits.badLinks`) and bad app keys (`limits.badKeys`): **30 per network per 15 minutes** each.
    Past it nothing is looked at, so a working link or key gets the same 429. Each key: **60 requests a minute**
    (`limits.keyRequests`).
- **The total number of boards is capped** at `MAX_BOARDS` = 500 (`server/boards/routes.js`), checked again inside
  the creating transaction. Creating past the cap is refused with a plain message ("Next Up is full"), never a silent
  failure; a free code's lookup already says so. The cap is how a public, account-free app stays bounded.
- **Board passwords** are stored as argon2id hashes (64 MiB, 3 passes, 1 lane; `server/core/passwords.js`), never
  in plain text, never in logs, never returned by any API or MCP tool. Codes are 3–32 letters (a–z), numbers and
  hyphens, case-insensitive, stored lower case (`server/core/codes.js`, shared with the client); passwords 8–128
  characters. The change history records that a board was created with or without a password and when the password
  changed, never the password or its hash, and those entries are never restorable.
- **Access is an httpOnly cookie per board** (`nu_access`, `Path=/api/boards/<code>`, SameSite=Strict, Secure over
  HTTPS; `server/boards/grants.js`), HMAC-signed with `server_secrets.access_grant_key` and carrying the board id and
  password version. The signature also covers the board's `access_salt` (migration 008: 16 random bytes, given once by
  a trigger, never changed or returned), so a grant belongs to that one board for good. A version older than the board's is "the board's password changed". Page script never sees it;
  the lock button asks the server to clear it.
- **A board's id is not its identity.** SQLite gives a purged board's id, and its cards' and events' ids, to later rows.
  Anything that outlives a request or an `await` (a cookie, a stream, a password being hashed) must also match
  `access_salt`; share links have their own salt and app keys never reuse an id. A page reconnecting its live stream
  sends the board's `createdAt` (`made`) and gets 404 `{ status: 'replaced' }` if a new board has the code
  (`server/test/board-identity.test.js`).
- **Every browser route to a board lives under `/api/boards/:code`** and, except `lock` and `unlock`, is registered after
  `requireAccess` in `server/boards/routes.js`, so it is protected by construction (the live stream included). A password board without access
  answers only `{ status: 'locked', code }` (plus `reason: 'password_changed'`), to every method and every path.
- **The display name is per browser** (localStorage) and is a label, not an identity: anyone can type any name. The
  history says "changed by <name>", never implies it was verified. It is asked for at a browser's first change, never
  just for viewing; "Not now" logs that browser's changes as "Someone". Creating a board counts as a change. Every
  change awaits `useAskName()` (`client/src/prefs/NamePrompt.jsx`) first. One key, `nu.displayName`, holds all three
  states: absent (never asked), `""` (answered "Not now", or cleared in Settings: never asked again), or the name.
- The only per-browser settings are the theme and the display name. (Which password boards this browser has unlocked
  is per-browser state, not a setting.)

## Share links and app keys

Rules shared with the client: `server/core/shareRules.js`. Tables, triggers and the key: migration 007.

- **What they give is built up, never cut down.** `server/share/view.js` is their only serializer: its own query names
  each column it reads. `sharedView` (viewers): `{ title, lanes: [{ id, name, cards: [{ title, logo, goLive,
  playerCount }] }] }`. `keyView` (app keys): the same, each card also with `id` and `position` (1 = top). **Never sent
  to either:** the board code, server info or whether it exists, player names, history, who changed what, whether the
  board has a password. Viewers get no ids. Never start from the board's normal answer and remove fields.
- **The link** is `/s/<token>`, one per board. The token is HMAC-SHA256 of the board id, a share version and a random
  per-link salt, keyed with `server_secrets.share_link_key` (read only by `server/share/links.js`); only its SHA-256
  is stored. The salt is there because SQLite reuses a purged board's id. Anyone with edit access manages it
  (`/api/boards/:code/share`, `server/share/routes.js`); New link and Turn off end open viewers at once, and turning
  sharing on again makes a new link. A password change leaves it alone unless sent `newLink: true` (one transaction).
  The page title is optional, up to 60 characters, "Shared board" without one, and refused if it contains the code.
- **Viewers** use `/api/shared/<token>` and `…/live` (`server/share/public.js`). Every link that doesn't work (wrong,
  old, off, deleting, purged) gives the identical 404 `link_gone`. Everything is no-store and noindex, sets no cookie,
  and the page's HTML is the general one (link previews say only "Next Up").
- **Viewers never get the board's event stream.** Theirs (`server/share/hub.js`) sends only `ready`, `changed` and
  `ended`, all with `{}`, and `changed` only when `sharedView` itself has changed: otherwise its timing would show that
  something hidden was edited. The page then reloads the safe answer. Viewer streams have their own counts.
- **App keys** (`server/keys/`): `nuk_` and 32 random bytes, shown once, only the SHA-256 stored; "Read" (`read`) or
  "Read and move cards" (`move`); at most `MAX_KEYS` = 5 per board, enforced by a trigger too. `/api/app` is their
  only address (`server/keys/api.js`): `GET /board` and `POST /cards/:id/move { lane, position, requestId? }`. The key
  alone decides the board: no code in any address or answer, no cookie read or set, no CORS headers ever.
- **A key's move is an ordinary move** (`server/cards/move.js`, shared with the browser's route): `card.moved` with
  the key's name as the actor, restorable. A `requestId` is remembered with its move until the key is removed
  (`app_key_moves`): repeating it never moves a card again; using it for a different move is refused. Keys can't do
  anything else, and a deleting board refuses their moves.
- **Managing either** needs edit access, asks the display name first, and logs `share.created`, `share.replaced`,
  `share.turned_off`, `share.title_changed { before, after }`, `app_key.created` / `app_key.removed
  { name, permission }`: never the token or key, never restorable.
- A deleting board can't be viewed through its link; restoring it makes the same link work again. Purging it deletes
  its link, keys and remembered requests.

## Settings page

- **Theme picker** (the five themes, with Light/Dark following the device by default as "Match device") and
  **display name**. Both are per browser.
- **"This board"** (`client/src/pages/settings/BoardSettings.jsx`): **change password** (password boards only;
  current password, new, and again; a confirmation before anything is sent, which offers "New share link too" when the
  board is shared; the check shares the wrong-password counter and shows its "too many tries" countdown), the **share
  link** and **app keys** (`client/src/share/`), and **delete board** (type the code to confirm). There is no
  "set" or "remove": a password is chosen only at creation and can never be removed. It shows only when Settings was
  opened from an open board (the top bar's Settings link carries the code in history state, `chrome/AppShell.jsx`)
  and the server still opens it for this browser; from the landing page or a lock screen it is absent. While the
  board is being deleted it shows the countdown and Restore instead.

## Images

- **No user-uploaded images, ever.** No upload endpoint of any kind, no image URLs typed by users, no fetching images
  from the internet. Card images come only from `logos/` in this repo (see `logos/README.md` for the convention).
  Adding a logo is a commit.
- Logo art is 1200 × 300 (spec and safe zone in `design/v1/Card-Anatomy.dc.html`). A card with no logo is a solid
  theme-coloured fill from the `--card-fb-*` tokens with the game name as text.
- **The library is built, not fetched.** Each file declares one logo (its id is the file name); display names are the
  title-cased file name unless `logos/names.json` says otherwise. `scripts/logos.js` reads and checks every file; it
  runs as `scripts/check-logos.js` in `npm run build` and again inside the client build (the `virtual:nu-logos`
  plugin in `client/vite.config.js`), so a bad file fails the build and the deploy. Cards store only the id; a card
  whose id isn't in the library (or whose image fails to load) shows the no-logo card. The server checks a logo id's
  shape only (it never sees `logos/`).

## Data rules

- **Retention is forever.** Boards and their full change history are kept indefinitely. Any exception must name its
  reason here. The one exception:
  - **Retired boards.** Anyone with edit access can delete ("retire") a board. It is soft-deleted (`deleted_at`) and
    restorable for 24 hours; after that the board and its whole history are purged and its code becomes free. Reason:
    with a 500-board cap and no accounts, a dead board would otherwise hold its code and a slot forever.
    (`server/boards/retire.js`.) `POST /api/boards/:code/deletion { confirm: <code> }` schedules it and logs
    `board.deletion_scheduled`; `DELETE …/deletion` restores it and logs `board.deletion_cancelled`. While deleting,
    the board's answers carry `deletion { scheduledAt, purgeAt, leftMs }` (`leftMs` measured by the server as it
    answers: the client counts down from that, never from its own clock against `purgeAt`); reading, History, the
    live stream and unlocking go on, every other write answers 409 `board_deleting`, and the database refuses every
    event but the deletion's own (trigger `events_paused_while_deleting`, migration 006), so nothing can change.
    The code stays taken and the board still counts against `MAX_BOARDS`. The sweep (`app.locals.sweep`, every
    `SWEEP_MS` = 10 min from `index.js`, and once at start-up) purges boards past 24 hours (players, cards, events,
    share link, app keys, board, in one transaction, re-checked inside it) and ends their live streams with `gone`; looking up or creating a
    code whose board is past its 24 hours purges it first, so the countdown reaching zero means the code is free. A
    restored board has `deleted_at` NULL and is never touched (the `*_purge_only_retired` triggers refuse it too).
- Deleting a card or player is a logged change that can be restored, never a hard delete. Cards are tombstoned
  (`cards.deleted_at`); the database refuses deleting a card row unless its board is retired.
- **Cards** (`server/cards/routes.js`, rules shared with the client in `server/core/cardRules.js`): title 1–60
  characters, an optional logo id, one of three lanes. At most `MAX_CARDS` = 200 live cards per board, checked inside
  the creating transaction, refused with a plain message. Edits and deletes carry the card's `version`; a stale one
  gets 409 `{ code: 'conflict', card }` with the latest, never a silent overwrite.
- **Moves** (`POST /api/boards/:code/cards/:id/move` `{ lane, index, afterId? }`): `index` counts the lane's other
  cards; `afterId` (the card just above the gap, null for the top) wins when it is still in that lane. Moves carry no
  version: if two people move one card at once the later write wins and both are logged (each mover's screen corrects
  on its next load). A move still bumps the version, so an edit sheet opened before it gets the conflict. Dropping a
  card where it is writes and logs nothing. Every change of lane or order is `card.moved`, the edit sheet's Lane
  dropdown included; an edit that renames and moves at once logs `card.edited` (lane unchanged) then `card.moved`.
- **The order a lane shows is one shared rule, `server/core/laneOrder.js`**, used by the board, the shared page, app
  keys, the MCP tools and every `index` or `position` in an answer or an event. Never sort cards any other way (no
  `ORDER BY position` for display). Up Next and Now Playing go by stored key. **Played goes by go-live date, newest
  first; the same date by title (case and accents ignored); no date last, by stored key.** It is worked out, never
  stored: Played's keys aren't rewritten, and `laneRows` / `laneIds` in `server/cards/store.js` are key order, for
  placing only.
  - A card moved to Played gets a key after the lane's last and shows at its date's place; `index`, `afterId` and an
    app key's `position` don't count there. A move of a card already in Played answers `moved: false` and logs nothing.
  - During a drag the slot sits at the date's place (`landingIndex`), and the live region says "by its date" or "last
    because it has no date". Trying to reorder inside Played (pointer, touch or Up / Down) shows `fixedOrderMessage`.
  - Moving a card there with no date offers "Add the date it was played" under it, or Skip (`DateOffer` in
    `Board.jsx`): only to the person who moved it, only for that move.
  - Restoring a move or delete into Played, or a date, puts the card where the rule says now, and the preview says so.
    A reorder inside Played logged before 1.1.2 can't be restored.
- **Card details** (rules shared with the client in `server/core/cardDetail.js`): the **go-live date** is a calendar
  date `'YYYY-MM-DD'` (2000–2099) or null, with no time or zone: it is never parsed as an instant
  (`new Date('2026-10-24')` shows the 23rd west of Greenwich); `client/src/cards/dates.js` works on the three numbers.
  On a card and in its panel a date shows its year only when that isn't the viewer's current year (`formatShort`,
  `useToday`, which turns over at midnight on a page left open).
  **Server info** is plain text up to 2,000 characters ('' when not set), stored as typed and shown escaped; the only
  links are http(s) URLs (`client/src/cards/linkify.js`, new tab, `rel="noopener noreferrer"`), never HTML or
  markdown. Both are edited in the edit sheet, carry the card's `version`, and log `card.detail_edited`.
- **Players** (`server/players/routes.js`, under `/cards/:id/players`): names 1–32 characters, at most `MAX_PLAYERS`
  = 100 live per card, no two alike ignoring case (`playerKey`, NFC + lower case; a partial unique index enforces it
  too). Sign-up order is `(created_at, id)`. Removing tombstones the row (`players.deleted_at`), so restoring it puts
  the player back where they were; the database refuses deleting, moving or renaming one. Sign-ups never bump the
  card's version (an open edit sheet still saves). Anyone with access adds any name and removes anyone, no confirm.
  Adding opens an inline box pre-filled with this browser's display name (unless it's already on the card); opening
  it awaits `useAskName()` like any change. A card's body carries `playerCount`; the list loads with the panel.
- **Order within a lane is a fractional key** (`server/core/positions.js`): placing a card writes only that card.
  Keys are capped at 64 characters; a placement that would pass the cap rebalances that one lane first (378
  consecutive moves into the same gap before that can happen); the answer then says `rebalanced: true` and the
  client reloads the board. A new card goes to the bottom of its lane.
- **The change log is `events`** (`server/core/events.js`): append-only (the database refuses updates, and deletes
  except when purging a retired board), indexed on `(board_id, created_at)`. Event types **declare themselves** with
  `declareEventType({ type, restorable, payload: zod object })` next to the feature that writes them
  (`server/boards/events.js`); `appendEvent` refuses undeclared types and any payload field not in the schema. Write
  the event in the same transaction as the change. Each payload holds enough to undo it without reading anything
  else. Types so far: `board.created` `{ hasPassword }`; `card.created` `{ cardId, card }`, `card.edited`
  `{ cardId, before, after }` (restorable), `card.deleted` `{ cardId, card }` (restorable), where a card state is
  `{ title, logo, lane, position, index }` (created and deleted also carry `goLive` and `serverInfo` from 0.6.0);
  `card.moved` `{ cardId, before, after }` (restorable), where each is only the place `{ lane, position, index }`;
  `card.detail_edited` `{ cardId, before, after }` (restorable), each `{ goLive, serverInfo }`;
  `card.restored` `{ cardId, card }` (restorable: deletes it again; written only by restoring a delete)
  (`server/cards/events.js`). One save that renames, re-dates and moves logs card.edited, card.detail_edited,
  card.moved in that order. `player.added`, `player.removed` and `player.restored`
  `{ cardId, playerId, name, position }` (removed and restored are restorable; `position` is the 0-based place in the
  sign-up list; `server/players/events.js`). `board.password_changed` `{}`, `board.deletion_scheduled` `{ purgeAt }`
  and `board.deletion_cancelled` `{}` (`server/boards/events.js`) are never restorable through History: a password
  change can't be undone, and a deletion has its own Restore. The share link and app key types are listed under "Share links and app keys". Card and player queries shared by routes and restores live in
  `server/cards/store.js` and `server/players/store.js`.
- **History** (`server/history/routes.js`, `client/src/history/`): `GET /api/boards/:code/history` pages the log
  newest first, 50 at a time (`?before=` cursor, at most 100 per answer, `?card=` for one card through the
  `(board_id, card_id, created_at)` index; `card_id` is a VIRTUAL column read from the payload, so no stored row was
  rewritten to add it). Each event type **declares** its line and its restore next to the feature that writes it:
  `declareEventType({ type, restorable, payload, line(payload, { cardTitle, isRestore }), restore: { plan } })`.
  Nothing in shared code switches on a type: the history route, `lineOf` and `planRestore` (`server/core/events.js`)
  only call what the declaration gives them. A restorable type must declare `restore.plan`.
- **Restore** offers on card edits (details included), deletes, moves and removed players, and on restores
  themselves. `restore.plan(ctx, event, opts)` only reads, and returns `{ refuse }` or `{ preview, apply(actor) }`;
  `GET …/history/:id/restore` shows the preview (now vs after, with a token), `POST` re-plans inside the write and
  applies only if the token still matches (else 409 `changed` with the new preview). A restore **never edits or
  removes an event**: `apply` makes the change and appends NEW events of the ordinary types, marked with the
  `events.restores` column (the event undone; a unique partial index lets each event be restored once, and a trigger
  keeps it on the same board). Undoing a delete writes `card.restored`, undoing a removal `player.restored`; both
  are restorable (delete / remove again), so a restore of a restore works. Restoring a move puts the card as close to
  its old lane and position as the board now allows and says so. An edit restores only the fields that event
  changed. A change to a card deleted since asks first and, with `withCard`, brings the card back too (refused at
  the 200-card cap). A removed player whose name has signed up again, or at the 100-player cap, is refused. A restore
  is a change: it needs access and asks the display name first. Password changes are logged but never restorable.
- **Live sync** (`server/live/`, `client/src/live/`) rides on `events`; there is no second channel of truth.
  `GET /api/boards/:code/live?since=<event id>&tab=<tab id>` is a Server-Sent Events stream, registered after
  `requireAccess` like every board route (a password board without access gets only the 403 `locked` answer, and no
  stream opens). It sends the board's events in id order, each as `id: <event id>` `event: change` with
  `{ entry, card, lane, player, board, own }`: the History entry (`describeEvents`, shared with the history route),
  the card, player and board as they are NOW (so applying one twice is harmless; `board.deletion` is how viewers see
  a deletion scheduled or restored), the card's lane keys (a rebalanced lane re-sorts), and `own` (this tab made it).
  Then `ready { head, board }` once caught up; `reset { head }` when more than `REPLAY_MAX` = 200 behind (the client
  reloads the board); `locked { reason: 'password_changed' }` and the stream ends when the board's
  `password_version` passes the one its access was granted at (checked on every write and heartbeat); `gone` and the
  stream ends when the board was purged (the page looks the code up again and finds it free). The cards
  answer carries `head` (the newest event id as of that read), where a freshly loaded board's stream starts.
  - Every non-GET board request notifies its board's streams once its answer has gone (`liveWrites`), and runs inside
    `appendContext` so the hub learns which tab (`X-NU-Tab`, random per page load, never stored) wrote each event.
    Nothing in the hub knows one event type from another.
  - A heartbeat comment every `HEARTBEAT_MS` = 25 s (Cloudflare cuts a connection after ~100 s of silence); the
    stream is `Cache-Control: no-store, no-transform` and `X-Accel-Buffering: no`, never compressed (compression
    holds events back). cloudflared flushes `text/event-stream` on every write.
  - Limits (`LIVE_LIMITS`, in memory): 20 open streams per network, 100 per board, 2,000 in all; past one, 429
    `too_many_streams` with Retry-After 30 and the client backs off. A board with no viewers holds nothing (its entry
    goes with its last stream; the heartbeat timer runs only while a stream is open). index.js ends every stream on
    shutdown, and browsers reconnect to the next process and catch up.
  - The client (`client/src/live/connection.js`) reads the stream with fetch (EventSource can't see 403/429), resumes
    after the last id it applied, skips any id at or below it, and is `live` only after `ready` and while bytes
    arrive (60 s of silence counts as dropped). States: connecting, live, reconnecting (backoff 1–30 s; `busy` on
    429), offline (the browser says so), down (still failing after 20 s). **Anything but live pauses editing
    everywhere** ("Editing paused until we reconnect." with Retry, which reconnects now). It reconnects at once on
    `online`, and on showing the page again after a quiet spell (sleep).
  - Applying (`client/src/cards/Board.jsx`): mid-drag every change is held until the drop (a remote delete of the
    held card cancels the drag and says who); an open edit sheet keeps what's typed, says "Changed by …" with Load
    their changes, and saves against the version it opened (the server's conflict check does the rest); a panel or
    edit sheet whose card was deleted says so. Someone else's change flashes the card with its name tag
    (`.flash-tag`, Card-States); this tab's own changes (`own`) never flash. No presence, typing or cursors.
  - The LAN port is HTTP/1.1: a browser allows ~6 connections per host there, so more than about five board tabs
    open at once on the LAN starve each other. Through the tunnel (HTTP/2) there's no such limit.
- Every time-series table has a composite index on `(parent_id, timestamp)`.
- Every query takes limit/cursor. No unbounded selects, ever.
- One SQLite file (`data/next-up.db`), shared by the web and MCP containers. On the server it lives in the deploy
  folder's `data/`, on a local disk, never on a network or FUSE share.
- **Backups** (`server/core/backup.js`): the web container copies the database every night at 04:00 UTC with
  SQLite's online backup (never a raw file copy), checks the copy with `integrity_check`, and keeps it as
  `next-up-YYYY-MM-DD.db` in `BACKUP_DIR` (`/backups` in the container; on the host, the folder in the `BACKUP_DIR`
  Gitea variable, on a different disk from the database on purpose). 30 days are kept; nothing else in the folder is touched. A failure is logged as `[backup] FAILED` and the
  earlier backups stay. A backup holds password hashes and the access-grant key: the share stays private.
  `server/tools/backup.js now | list | verify <file>`; `RESTORE.md` is the restore procedure.
- Migrations live in `server/core/schema.js` (`{ id, up(db) }`). Never edit or reorder one that has shipped.

## Hosting and networking

- **This repo is public.** Never commit the server's hostname, addresses, paths, network ranges, tunnel name or
  internal URLs, in code, comments, docs, tests, commit messages or branch names. They live in Gitea Actions
  variables and the owner's private ops notes, outside this repo. Test fixtures use made-up or documentation
  addresses.
- A home server, one deploy folder (Gitea variable `DEPLOY_DIR`). Two containers from one image: `next-up` (web, port
  **3230**) and `next-up-mcp` (MCP, port **3231**).
- **Host ports bind to `BIND_IP` only, never `0.0.0.0`** (`server/test/compose-guard.test.js` fails otherwise).
  `BIND_IP` and the backup folder `BACKUP_DIR` are required in `docker-compose.yml` with no default; the deploy
  passes both from Gitea variables. Inside the containers the processes listen on `LISTEN_HOST=0.0.0.0`, the
  container's own interfaces; locally they default to `127.0.0.1`.
- **Only the web app is in the tunnel**: `nextup.postnerfclarity.com` → port 3230 on `BIND_IP`. The MCP server is
  LAN-only; never add it to the tunnel.
- The tunnel's ingress is managed in the Cloudflare Zero Trust dashboard by the owner. Never change tunnel config,
  the cloudflared container, Gitea or its runners from this repo.
- `/health` (both containers) returns `{ status, service, version }` and nothing else: it is public.
- **Security headers** on every web answer (`server/core/headers.js`): a Content-Security-Policy allowing only this
  origin (`script-src 'self'`, `style-src 'self'`, no `unsafe-inline`; `frame-ancestors 'none'`), `nosniff`,
  `Referrer-Policy: no-referrer` (a board's URL holds its code), and a Permissions-Policy that denies every device
  feature. So: no inline `<script>` or `<style>` anywhere (the theme boot is `client/public/theme-boot.js`), nothing
  from another origin. React's `style={…}` is fine (it goes through the CSSOM). Hashed `/assets/*` are cached for a
  year as immutable; `index.html` is revalidated on every load.

## Deploy

Push to `main` → `.gitea/workflows/deploy.yml`: fast-forward the host checkout, `docker compose up -d --build`, then
probe both ports on `BIND_IP` until healthy (~90 s), fail on any restart in the following 15 s (a crash on boot fails
the deploy), and fail unless both report the version in the pulled `CHANGELOG.json`. It fingerprints `.env` before
and after and fails if it changed. Its preflight also refuses to deploy unless `BACKUP_DIR` exists on the host
(compose mounts it with `create_host_path: false`; without the check, `up` would fail after stopping the site).
Host-specific values are Gitea Actions variables (`DEPLOY_DIR`, `BACKUP_DIR`, `BIND_IP`);
preflight fails if any is unset. Never hardcode them back into the workflow or compose file.

**Gitea is never reached by a container IP** (Docker hands those out again on restart, which broke the 1.1.0 deploy).
Preflight finds the running container whose image is `gitea/gitea` (or the optional variable `GITEA_CONTAINER`, for a
host with more than one) and checks that it answers; none, several or no answer fails there, before anything is
stopped. The git helper joins its network namespace and fetches from `http://127.0.0.1:3000`
(`server/test/deploy-guard.test.js`).

## Credentials

- **The app never writes `.env`** (the deploy fingerprints it). Everything in it is added by hand.
- The only secret in `.env` is `MCP_BEARER_TOKEN` (min 16 chars, `npm run gen-token` prints one). It is read at start-up:
  restart `next-up-mcp` after changing it. Without one the MCP server answers 503 to everything but `/health`.
- The key that signs access cookies is generated by a migration into `server_secrets` (in the database, not
  `.env`). Nothing may read it except `server/boards/grants.js`.
- `TRUSTED_PROXIES` (optional, not a secret) is read at start-up; a malformed value stops the web app from booting.
- `share_link_key` is made by a migration too; nothing may read it except `server/share/links.js`.
- Server logs never contain a board code or a share token (`loggablePath` in `server/core/errors.js` turns them into
  `:code` and `:token`), a request
  body, a password or hash, a cookie, a token, an app key or server info.
- Never log or return a token (a share link goes only to someone who can edit its board; an app key is shown once), a board password or its hash, an access cookie or the signing key, including inside
  error messages.

## MCP

- Read-only, in its own container and port, bearer token on every request (`server/mcp/app.js`), Streamable HTTP at
  `POST /mcp` (stateless).
- **Tools are declared as resolvers** in `server/mcp/resolvers/` and listed in `resolvers/index.js`
  (`{ name, title, description, input, resolve(args, ctx) }`). The MCP layer registers whatever is listed; never edit
  `mcp/server.js` or `mcp/app.js` to add a tool. Every tool is registered with `readOnlyHint`.
- The MCP process opens the database `query_only`: SQLite itself refuses writes from it.
- Keep tool names stable: a rename breaks every connected client.
- **What MCP can never return**: board passwords or their hashes, the token, the access-grant key, the share-link key, a
  share link or an app key, anything that unlocks a password board or grants editing. It can't use a link or key either.
  (`get_history` words their events as History does: a key's name, never the key.)
- **Boards by code only** (`server/mcp/resolvers/board.js`): every board tool takes the code it was given. No tool
  lists, searches or enumerates boards or codes, and no answer or error names a code the caller didn't give. A
  password board answers exactly `{ status: 'locked' }` to every tool and every argument (the hash is never even
  read), and no tool takes a password. A board past its 24 hours of deleting is "no board" (the MCP can't purge it).
  Every board tool's description says password boards answer only "locked".
- Tools so far: `get_version`; `get_board(code)` (lanes in order, each card's id, title, logo, go-live date, player
  count and 1-based position; `deletion` or null); `get_card(code, card)` (by id, or exact title ignoring case;
  `ambiguous` with the choices when a title fits more than one; players in sign-up order); `get_history(code,
  limit?, before?)` (20 by default, at most 100, newest first, each change as History words it via `describeEvents`,
  never a payload). Tested end to end over MCP against a real file in `server/test/mcp-read.test.js`.

## Honesty rules

- **Never invent or mock data**, including during development: no placeholder boards, sample cards or fake players.
  An honest empty state beats a plausible fake.
- **Suggest, never assert.** Anything uncertain routes through the user, shows its evidence, and remembers rejections.
- "Nothing here" and "no coverage here" must look different.
- Stale data shows its age. If live sync drops, say so; never show a board as live when it isn't.
- Wherever editing is paused because we're offline, say "Editing paused until we reconnect." with a "Retry" button.
  While a board is being deleted, editing is paused too, and the board says so with the countdown and Restore.

## Design

**`design/v1/` is the source of truth for the UI.** Read the relevant artboards and `design/v1/nu.css` before
building any screen; where an artboard contradicts this file, this file wins and the conflict gets raised.

Apple styling: glass, translucency, restraint, content-forward. No navigation menu: a sticky glass top bar with the
name and its buttons (Share and History on a board you can open, Settings), and one glass strip along the bottom with the
version on the left and the coffee link on the right.

- **The bottom strip** (`client/src/chrome/AppShell.jsx`, class `coffee-bar`) is pinned to the bottom of the
  viewport on every page: "Next Up v0.x.y · What's new" (to /changelog) on the left, and on the right one plain link
  to https://buymeacoffee.com/PathPlays (new tab, `rel="noopener noreferrer"`) with an inline stroke icon. There is
  no other version element. **Never** a script, widget, pixel, third-party logo or analytics. It is glass the page
  scrolls under; it sits below dialogs, sheets and toasts; the page's end clears it with `--coffee-bar-h` of bottom
  padding, toasts and the drag hint sit above it, and drag auto-scroll measures from its top edge (it keeps the
  class `coffee-bar` for that). It takes no pointer events during a drag. At 390 px both links fit on one line;
  narrower than 360 px they wrap and `--coffee-bar-h` doubles.
- **The top bar** is sticky glass across the window (`.topbar-bar`); the page scrolls under it, and `html`'s
  `scroll-padding` keeps anything scrolled into view clear of both bars. Drag auto-scroll's top band starts at its
  bottom edge.
- **Reduce motion**: under `prefers-reduced-motion: reduce`, things fade instead of sliding, scaling or rising, and
  nothing pulses or shimmers for ever (the keyframes are redefined inside the media query, `tokens.css` and
  `overlay.css`); a spinner still turns.
- **Focus never falls to the page.** A new page focuses its heading (and follows it if the page replaces it, until
  the reader first presses a key); a dialog gives focus back to what opened it, or the dialog it came from, or the
  page heading; a control that disappears or becomes disabled under focus hands it on (Settings' change-password,
  the lock screen, player chips). Fields that are busy are `readOnly` or `aria-disabled`, not `disabled`, when they
  hold focus. A heading focused by a page shows its ring only to someone using the keyboard (`data-keyboard` on
  `<html>`, `client/src/chrome/inputMode.js`).

- **Themes:** Light, Dark, Legacy, Pastel, Cyberpunk. The theme boot script (`client/public/theme-boot.js`, loaded from `client/index.html`) applies the stored
  theme (`nu.theme` in localStorage) before first paint; unset, Light/Dark follow the device ("Match device"). Dark
  is glass. **Legacy is flat**: no blur or translucency, 1 px borders, small radii, squared buttons; cards stay
  pills.
- **Glass needs something to blur and an edge.** Light and Dark have coloured backdrop fields (`--blob-*` and a warm
  field in `--backdrop-pattern`); every glass pane has `--edge` (a `--hairline-w` rim in `--glass-rim` and a 1 px top
  `--glass-sheen`); the bars use `--surface-bar`. All are theme tokens in `client/src/theme/tokens.css`, never
  one-off styles. Text on glass is checked at 4.5:1 or better against the brightest backdrop pixel under it, in a
  browser, in every theme, including with cards scrolled under the bars. No-logo cards stay solid. The themes and shared tokens in `client/src/theme/tokens.css`
  come from `design/v1/nu.css`; change them there first.
- **Top bar option A**, with the board's code chip. On a password board unlocked in this browser, the chip carries the
  lock button that forgets the unlock.
- **Phones (390 px):** the three lanes stack vertically. Moving a card is long-press, drag with auto-scroll near the
  edges, a drop slot, plus a Lane dropdown in the edit sheet.
- **A card's name never covers the logo's lettering**: every logo's lettering starts at 52% of the art's width
  (`logos/README.md`), so the name ends by the card's middle and wraps to two lines in smaller type. The whole name is
  in the tooltip, for screen readers, and in the panel's header. This replaces Card-Anatomy's one line at 62%.
- **Cards** are wide pills (`design/v1/Card-Anatomy.dc.html`, `Card-States.dc.html`), keyboard-reachable
  (`role="button" tabindex="0"`): Enter opens, Space lifts, arrows move.
- **Moving cards** is `client/src/cards/useCardDrag.js`: native pointer events and keys, no library. Mouse drags
  start after 5 px; touch lifts after a 350 ms hold that moves under 8 px (sooner movement is a scroll). During a drag
  nothing re-orders: neighbours slide by `--shift` pitches, the slot sits at `--at`, the dragged `<li>` follows by
  an inline transform, and the real order changes on drop (see "Bugs that cost us"). Every step is announced in a
  live region ("Lifted Valheim. Up Next, position 2 of 5."). A drop shows at once and is put back if the server
  refuses; it asks for the display name first like any change.
- **Buttons never clip or truncate their labels.** Sizes come from the `--btn-*` tokens, never inline sizes on a
  button; touch targets are at least 44 px.
- **No native `<select>`** (nor `<datalist>` or native date/time/colour pickers): their popups ignore the theme
  (home-dashboard: dark themes showed light text on a light popup). The one themed dropdown is
  `client/src/chrome/Dropdown.jsx` (the logo dropdown, `client/src/cards/LogoPicker.jsx`, is its searchable cousin); use it everywhere;
  the go-live date gets a themed date picker, not `<input type="date">`.

## Bugs that cost us (in home-dashboard): don't reintroduce

- **Interactive elements inside a card must sit above the card's full-size click target.** In home-dashboard a
  button stacked under the card's link opened the link instead (reproduced with real input). Anything clickable on a
  card sits above its click layer, and is tested with real input.
- **Write `-webkit-backdrop-filter` before `backdrop-filter`.** The production CSS minifier keeps only the last of the
  pair when they share a value; written standard-first, the build shipped only the prefixed one, which Chrome and
  Edge ignore, and every glass surface lost its blur on the live site (0.2.0–0.3.0) while `npm run dev` looked fine.
  `server/test/client-css.test.js` enforces the order. Check glass in a production build, not only in dev.
- **Effect cleanup:** arrow-function effects use block bodies, never concise bodies. A concise body returns its
  value, which React calls as cleanup.
- **A drag must not move the node that holds the pointer.** Re-ordering the DOM mid-drag (React moving a keyed node)
  makes the browser release pointer capture, and a drag whose end listeners lived on that node wedged the app. Keep
  the dragged node's identity stable for the whole drag: derive the visual order from state and change the real
  order only on drop. **End-of-drag listeners live on window/document**, and a drag ends, cleaned up, on release,
  pointercancel, lostpointercapture, blur, a hidden page, the context menu, Escape, an exception, or a watchdog.
- **A container's own hostname wins over Docker DNS.** Never give a container a hostname that matches a name
  something else proxies to.
- **Back off per service, not per host.** Only sustained success resets.
- **A page reached from the bottom bar opened scrolled to the bottom.** New pages open at the top with focus on the
  heading; Back returns to where you were (`client/src/chrome/scrollMemory.js`, copied over for this reason).

## Testing

- `npm test` (node:test, `server/test/`). `npm run build` runs `scripts/check-changelog.js` first.
- API tests use `startApp()` from `server/test/helpers.js`: an in-memory database, its own limits and a clock the
  test moves (`clock.advance(ms)`), and `ip` per request as CF-Connecting-IP. Never point a test at `data/`.
- Test the empty state with a fresh browser profile and an empty database.
- Verify a fix's test catches the bug by running it against unfixed code.
- Live sync: `server/test/live.test.js` reads real streams from `startApp()` (its `live` is the hub; `close()` ends
  open streams first), and `server/test/live-client.test.js` runs the client's connection against a fake fetch and
  clock.
- Password changes, deleting, restoring and purging: `server/test/board-settings.test.js` (`sweep()` from `startApp()`
  runs the purge on the test's clock).
- Share links and app keys: `server/test/share.test.js` and `server/test/app-keys.test.js`. A unique marker sits in
  every private field and must appear in no viewer or key answer, error or live signal: add one for any new field.
- Drag tests use real input (DevTools protocol) or a lost-capture simulation: events dispatched from page script never
  engage real pointer capture, so they hide drag bugs.
- Visual pass in at least two themes, plus phone width (390 px), with no horizontal scroll.
- Played's order, in every place it shows, and the year rule: `server/test/played-order.test.js`.
- Backups: `server/test/backup.test.js` (real files in a temp folder, writes landing mid-copy). Headers and log
  redaction: `server/test/headers.test.js`. The CF-Connecting-IP trust check end to end over two real client
  addresses (`::1` and `127.0.0.1`, `startApp({ host: '::' })`): `server/test/network.test.js`.
- Contrast on glass is measured on real pixels: hide the text, screenshot its line boxes, compare its colour with
  every pixel. axe can't see through blur and misreports glass both ways.

## Changelog

`CHANGELOG.json` at the repo root is the single source of version truth: the server (`server/core/version.js`), the
client's bottom bar and What's new page (`client/src/release.js`), `/health` and MCP all read it.
`scripts/check-changelog.js` runs before the build, so a malformed entry fails the build and the deploy.

```json
{ "version": "0.x.y", "date": "YYYY-MM-DD", "title": "…",
  "sections": { "New": […], "Improved": […], "Fixed": […] } }
```

Newest first. Omit sections that don't apply (`Removed` is also allowed).

- **PATCH** (0.x.1) for fixes, small additions and refinements. The default.
- **MINOR** (0.x.0) for a genuinely new capability.
- **1.0.0 was reached on 2026-10-16**: the full agreed spec working live and used by Post Nerf Clarity for a real
  game rotation (the `testboard` board, on desktop and phone). Releases after it follow the same PATCH / MINOR rules.

## Roadmap (after 1.0)

Planned, not specced. Each gets its own spec here before it is built.

- Easter eggs and mini-games: off by default, with cryptic changelog entries.
- Steam update badges on cards.
- A public Discord bot.

Write entries for someone reading them in six months: what changed from a user's point of view, not which files moved.
