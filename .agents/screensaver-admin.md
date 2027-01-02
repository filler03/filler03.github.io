# Screensaver Admin

The Christmas TV screensaver at `/screensavers/christmas/` is configured through
`/screensaver-admin/` with runtime state in SQLite
(`/var/lib/screensaver-admin/screensaver.db`); `public/screensavers/christmas/state.json`
is a legacy-compatibility mirror for old loaded TV pages.

## Access

- **Live admin URL:** `https://filler03.duckdns.org/screensaver-admin/` — the
  live-only panel: editable **live settings** (Reload / Reset to defaults / Save
  settings, plus live reset-local-storage), a **Screen message** card for editing
  the live headline/subtext (Update live / Clear message, broadcasts live content
  SSE), and Connected screens. Its toolbar links to Test Admin (`Test Admin`);
  it has **no publish/copy buttons and no version indicator**.
- **Connected screens per panel:** Live Admin's Connected screens card lists
  only live-channel SSE connections; Test Admin's lists only preview-channel
  connections. `/api/clients` still returns both channels for API callers.
- **Test admin URL:** `https://filler03.duckdns.org/screensaver-admin/test/` —
  separate preview-draft panel (linked from the main site) with settings
  (Reload / Reset to defaults / Save test settings), screen message card, and
  Connected screens, plus toolbar links to Live Admin (`Live Admin`) and the
  preview page (`Open preview`). All edits target the preview draft
  (`?mode=preview`, preview SSE) and never touch live content/settings,
  `state.json`, or live SSE screens. The Screen message card edits preview
  `headline`/`subtext` via
  `POST /api/admin/message?mode=preview` and clears with blank fields; connected
  screens shows live/preview channels with device IDs.
- **Publishing — Not in UI (API + assistant/script only):** the owner publishes by
  asking the assistant, which calls the API endpoints below; the admin panels
  expose no publish/copy controls. After publishing to live, commit and push the
  resulting changes automatically (owner standing instruction).
  - **Publish test page to live (`POST /api/admin/publish-test`):** copies preview
    `index.html` (+ preview `media/*` files) into live and publishes the preview
    publishable content fields (`mode`, `itemSeconds`, `items`,
    `objectDefinitions`): bumps live content revision, rewrites `state.json`, and
    broadcasts live `content` SSE. It **preserves the live-admin screen message**
    (`headline`, `subtext`) and does **not** touch live admin settings
    (`settings`, `resetLocalStorage`). Live TVs pick up new HTML on their next
    page load/screensaver restart; active SSE screens get content immediately.
  - **Copy test settings to live (`POST /api/admin/copy-settings`):** copies
    preview admin settings only (tree scroll/height/density/margin/poll fields),
    updates live settings timestamp and settings revision, rewrites `state.json`,
    and broadcasts live `settings` SSE. It does not touch live HTML or
    message/content.
- **Version comparison — Not in UI (API only):** `GET /api/admin/status` compares
  settings, publishable content (excluding live-admin `headline`/`subtext`), HTML
  bytes, and preview media files, returning
  `status` (`in-sync`/`test-ahead`/`live-ahead`/`diverged`), changed parts, and
  directions (`test`/`live`/`mixed`/null). Direction uses settings/content update
  timestamps and file mtimes; data equality uses normalized settings/content
  without revision counters.
- **Auth:** none currently, by explicit owner request. The live admin URL edits
  live data; the Test Admin URL edits the preview draft; not a general-purpose
  admin panel.

## Service and runtime store

`apps/tv-screensaver-admin/server.js` is a zero-dependency Node HTTP service:

- Binds `127.0.0.1:3500`, systemd unit `screensaver-admin.service` (runs as
  `deploy-bot`). The unit declares `StateDirectory=screensaver-admin` and
  `DATA_DIR=/var/lib/screensaver-admin`.
- **Runtime state is SQLite:** `/var/lib/screensaver-admin/screensaver.db`
  (`kv`, `devices`, `reminders`, `acks` tables). The `state.json` file under
  `public/screensavers/christmas/` is now a compatibility mirror for the old
  static TV client: it is imported into SQLite on first boot, and rewritten on
  live settings/content saves (version preserved) but **not** on reminder or
  preview-draft changes.
- **Message history:** SQLite table `message_history` records every live/preview
  change to `headline` or `subtext` (previous + new values, `source`
  `admin`/`content-api`, `created_at`). No-op content updates that leave the
  message unchanged add no row. History is kept without a row cap (append-only;
  no automatic pruning); the append is tiny and read only through the
  loopback-only history API by the deploy bot (its Filler Site history viewers
  and notification poller). Admin panels no longer show message history. The
  deploy bot polls this endpoint every 2s and posts each new Live/Test edit to
  its `#deploy-bot` channel with the new headline/detail-line content (see
  `deploy-bot-jf/lib/filler-notify.js`).
- **Preview draft store:** separate `kv` keys `preview:settings`,
  `preview:content`, `preview:reset`, `preview:settingsRevision`; initialized once
  by cloning current live settings/content (preview content revision starts at 1).
  Preview draft changes never write `state.json` and never broadcast on live SSE.
- **Content write token:** `/var/lib/screensaver-admin/content-token` (mode 0600,
  `deploy-bot`; generated on first start unless `CONTENT_TOKEN` is set). Required
  as `Authorization: Bearer …` for content/reminder writes. Never print, commit,
  or paste it. This is not a general admin-panel password.
- Serves the panel from `apps/tv-screensaver-admin/public/index.html` at `/`.
- All responses use `Cache-Control: no-store, no-cache, must-revalidate`.
- Nginx route `/screensaver-admin` → `127.0.0.1:3500` is registered in the deploy
  bot's `domainMappings["filler03.duckdns.org"].routes` registry; nginx is
  regenerated with the registry's `applyDomains` path rather than hand-editing
  `deploy-bot-sites.conf`.
- SSE works through that route because the service sends `X-Accel-Buffering: no`,
  15s heartbeat comments, and does not rely on buffered proxy responses.

### API

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/api/state` | none | Flat compatibility state (`meta` + settings + reset + content base fields, no revisions/reminders); `?mode=preview` returns draft state |
| `POST` / `PUT` | `/api/state` | none | Update settings + `resetLocalStorage` (legacy admin endpoint); `?mode=preview` edits preview draft; response adds `settingsRevision` + `sseDeliveries` |
| `GET` | `/api/settings` | none | Settings snapshot: meta + settings + `resetLocalStorage` + `settingsRevision` + `serverTime`; `?mode=preview` returns preview draft settings |
| `POST` / `PUT` | `/api/settings` | none | Validate/update settings + `resetLocalStorage`; `?mode=preview` edits preview draft; returns settings snapshot + `sseDeliveries` |
| `GET` | `/api/content` | none | Current content snapshot: content fields, `revision`, `updatedAt`, `serverTime`, active `reminders`; `?mode=preview` returns draft snapshot (reminders empty) |
| `POST` / `PUT` | `/api/content` | Bearer content token | Partial content update (`headline`, `subtext`, `mode`, `itemSeconds`, `items`, `objectDefinitions`); `?mode=preview` edits draft; live bumps revision, mirrors base fields to `state.json`, broadcasts SSE |
| `POST` | `/api/ephemeral` | Bearer content token | One-shot event (`{type:"ding"|"reload", channel?:"live"|"preview"}`, default live); broadcasts `event: ephemeral` with `{id,type,channel,sentAt}` only to active SSE connections on that channel and returns `{ok,event,sseDeliveries}`. `ding` plays the chime; `reload` makes each client fetch and load its page fresh (adds a cache-busting `_r` query and replaces the URL; falls back to `window.location.reload()`). **No SQLite/content-revision/`state.json` write, no replay on reconnect**, no queue if no clients are connected |
| `POST` | `/api/admin/reload` | none (admin UI/API route; same trust as settings) | Send `type:"reload"` ephemeral event to one channel (`{channel:"live"|"preview"}`, default live). Returns `{ok,event,sseDeliveries}`; **no persistence/replay**. Used by the **Reload screens** button in both admin panels (Live Admin sends live, Test Admin sends preview) |
| `POST` / `PUT` | `/api/admin/message` | none (admin UI route; same trust as settings) | Update/clear persistent screen message (`headline` and/or `subtext`, trimmed, ≤300 chars each); `?mode=preview` edits draft only; live mirrors `state.json` and broadcasts `content` SSE; returns snapshot + `sseDeliveries` |
| `GET` | `/api/admin/message-history` | loopback-only (deploy bot) | Message edits for one scope (`?mode=preview` for preview, default live), newest first; public/nginx requests get 403. No row cap; optional `limit=<n>` returns only the newest n (omit or `limit=all` for all): `{ok, scope, total, entries:[{id, scope, source, headline, subtext, previousHeadline, previousSubtext, createdAt}]}` |
| `POST` | `/api/admin/publish-test` | none (API-only; invoked by assistant/script) | Publish test page: copy preview HTML + preview `media/*` to live and preview publishable content (`mode`, `itemSeconds`, `items`, `objectDefinitions`) to live (bumps live content revision, writes `state.json`, broadcasts live `content` SSE); preserves live-admin `headline`/`subtext` and **does not copy settings**; returns `{ok,publishedAt,html,content,sseDeliveries}`. Add `?reload=1` to also broadcast a live `reload` ephemeral after publishing (default off) |
| `POST` | `/api/admin/copy-settings` | none (API-only; invoked by assistant/script) | Copy preview admin settings to live only: sets live settings + `settingsUpdatedAt`, bumps live `settingsRevision`, writes `state.json`, broadcasts live `settings` SSE; returns `{ok,settings,sseDeliveries}` |
| `GET` | `/api/admin/status` | none (API-only) | Compare preview vs live: `status` = `in-sync`/`test-ahead`/`live-ahead`/`diverged`, `hasDifferences`, `hasUnpublishedChanges` (test-newer truthy), `changed:{settings,content,html,media,mediaFiles}`, `directions:{settings,content,html,media}` (`test`/`live`/`mixed`/null), plus preview/live revisions, settings/content update timestamps, and HTML hash/bytes/modifiedAt |
| `GET` | `/api/preview/content` | none | Preview draft content snapshot (reminders empty) |
| `GET` | `/api/preview/settings` | none | Preview draft settings snapshot |
| `GET` | `/api/preview/events` | none | Preview SSE stream (same format as `/api/events`, preview draft snapshots) |
| `POST` | `/api/preview/device/heartbeat` | none | Preview heartbeat: returns preview content/settings; refreshes preview SSE metadata, does not write live `devices` |
| `POST` | `/api/preview/device/ack` | none | Preview ack (validates device/kind; `kind:"reset"` clears preview reset flag; no live ack rows) |
| `POST` | `/api/preview/ack-reset` | none | Clear preview reset flag and return preview state |
| `GET` | `/api/clients` | none | Active SSE snapshot: top-level totals plus `channels.live`/`channels.preview` `{devices, connections, unidentifiedConnections, deviceIds}`; each entry in `clients` has `channel` and connection metadata; stale closed connections are pruned |
| `GET` | `/api/events` | none | Live SSE stream (`text/event-stream`): `retry: 3000`; initial + incremental `event: content` and `event: settings` snapshots; 15s `: ping` heartbeats |
| `GET` | `/api/reminders` | none | List active/upcoming (non-cancelled, non-expired) reminders |
| `POST` | `/api/reminders` | Bearer content token | Create/update a reminder; bumps revision, broadcasts SSE, schedules start/expiry sweep |
| `DELETE` | `/api/reminders/:id` | Bearer content token | Cancel a reminder; bumps revision, broadcasts SSE |
| `POST` | `/api/device/heartbeat` | none | Upsert device (`deviceId`, optional `pageVersion`, `contentRevision`); returns `{ok, serverTime, content, settings}` and refreshes SSE client metadata |
| `POST` | `/api/device/ack` | none | Record ack/event (`deviceId`, `kind`, optional `refId`, `meta`); `kind: "reset"` also clears `resetLocalStorage` |
| `POST` | `/api/ack-reset` | none | Legacy reset ack; clears `resetLocalStorage` |
| `GET` | `/health` | none | `{ ok: true, sseClients: N }` |

Only the allowlisted settings below plus `resetLocalStorage` are accepted by the
settings endpoints; content/reminder fields must use their dedicated endpoints.
Reminder fields: `id` (optional, 1–80 safe chars), `title` (required, ≤200),
`body` (≤2000), `startAt` (ms or ISO, default now), `expiresAt` (ms or ISO) or
`ttlMs` (default 60000, max 30 days), `priority` (default 0), `targetDevices`
(optional array of device IDs; omit = all), `source` (≤64), `dedupeKey` (≤128;
dedupes non-cancelled same-source reminders). Start/expiry timers bump the
revision and broadcast without rewriting `state.json`.

Runtime devices/acks keep `page_version`, `content_revision`, `last_seen_at`, ack
`kind`/`ref_id`/`at`/`meta`. They are groundwork for targeting and confirming
reminders/reloads; the admin UI does not expose them yet.

SSE clients are held as a Map with per-connection metadata (`connectionId`,
`channel`, `deviceId`, `name`, `pageVersion`, client IP, user agent,
`connectedAt`). Live and preview connections are isolated: content/reminder
broadcasts, settings saves, and ephemeral events target only connections on that
channel; reminders carry `targetDevices` and each page filters locally.
Settings are stored with a `settingsRevision` (`kv` key) and each save/confirmation
broadcasts `event: settings` with the flat settings + meta + reset flag, revision,
and server time (no HTML reload; `version` is diagnostic only on the new page).
`POST /api/state`/`/api/settings` responses include `sseDeliveries` (newest
connection metadata list; empty array when none) and the admin panel displays
the count and connection details under the status line after saving. The actual
number of recipients is whatever `/api/events` connections are open at save time
(old TV page is not connected until updated; offline/asleep clients catch up on
reconnect via initial SSE snapshot/heartbeat/content poll).

### Frontend hooks (already in `index.html`, no state version bump required)

- **Path-aware preview mode:** the page computes `PREVIEW_MODE` when
  `location.pathname` starts with `/screensavers/christmas-preview`; in preview
  it uses `/screensaver-admin/api/preview/*` endpoints, storage prefix
  `tvs-screensaver:preview:` (device/scene/settings keys separate from live), and
  injects the `Preview - test area` badge/title. Promotion copies the preview
  page into the live folder where the same code uses live APIs and shows no
  badge. Preview host responses are `no-store` via
  `/etc/nginx/conf.d/screensaver-filler-cache.conf`.
- Device ID stored at `tvs-screensaver:device:v1` (preview:
  `tvs-screensaver:preview:device:v1`); storage schema marker
  `tvs-screensaver:schema` = `2` (currently a no-op migration checkpoint).
- **Local scene/settings persistence is disabled by default** via
  `LOCAL_PERSISTENCE_ENABLED = false` in `index.html` to avoid periodic disk
  writes. The load/save functions, schema migration, listeners, and 2.5s scene
  interval remain in place and are gated by that flag; set it to `true` to
  re-enable scene/settings persistence. Device ID remains in `localStorage` so
  heartbeats/SSE/reset targeting stay stable; only its initial write occurs.
- On load the page fetches `/api/settings` + `/api/content` (preview equivalents
  in preview mode), opens `EventSource('/screensaver-admin/api/events?deviceId=…')`
  (or `/api/preview/events`), and sends a device heartbeat immediately, on version
  change, every 60s, and on online/visible. If SSE errors, it falls back to
  polling `/api/content` every 60s (stopped when SSE reconnects). There is no
  periodic `state.json` poll or page reload on the new page.
- The page listens to all SSE events: `content` updates headline/subtext/items/
  reminders; `settings` applies config/meta/reset through `settingsRevision`
  ordering (stale revisions ignored; reset at a given revision runs once;
  version updates only refresh diagnostics/pageVersion, never reload HTML);
  `ephemeral` is channel-scoped and handles `type:"ding"` by playing the
  preloaded `screensavers/christmas/media/ding.wav` (HTMLAudioElement, relative
  volume 0.65; WebView media autoplay is allowed by the DreamService setting),
  and `type:"reload"` by loading the page fresh (a cache-busting `_r` query
  with `location.replace`, falling back to `window.location.reload()`). Ephemeral reloads come from the admin **Reload screens** button
  (`POST /api/admin/reload`) or `publish-test?reload=1`; they are optional and
  off by default. Ephemeral events are never replayed on reconnect/startup, so
  a screen that is offline/asleep when sent will not reload later. Heartbeat
  responses also apply the latest `content` + `settings` snapshots.
- Reminder overlay (`#reminders`) renders active reminders targeted to this
  device (or untargeted), marks `reminder_shown` once per ID via `/api/device/ack`,
  hides at `expiresAt` using the server-time offset, and is re-synced by SSE/poll.
- Local-storage reset clears scene/settings but preserves device ID and schema
  marker, then sends both `/api/device/ack` (`kind: "reset"`) and legacy
  `/api/ack-reset`.
- Current live state remains version `1.3.3`; the currently loaded old TV page is
  unaffected and continues polling `state.json`; a fresh page load/restart gets the
  new no-poll page code automatically (no version bump required).

## Settings (applied live over SSE/heartbeat)

| Key | Default | Range | Effect |
|---|---|---|---|
| `minAnimals` | `2` | 0–20 | Minimum active total animals (dogs + big cats); seed picks between min and max, departures at min immediately spawn a replacement |
| `maxAnimals` | `4` | 1–20 | Maximum active total animals (must be ≥ min); lowering it sends excess animals off-screen |
| `pollSeconds` | `600` | 5–3600 | Legacy poll interval for the old pre-SSE TV page only |
| `resetLocalStorage` | `false` | boolean | One-shot TV local-storage reset request |

Camera pan/scale and tree settings were removed from the admin panels and the
server allowlist; legacy stored values are ignored. `minAnimals`/`maxAnimals`
are validated server-side (`minAnimals <= maxAnimals`). In both admin panels the
fields are linked (lowering max below min updates min, and raising min above max
updates max); number inputs are left-aligned and select-all on tap/click so
mobile typing replaces the existing value instead of inserting at its left edge.

## Page updates, SSE, and polling

- **Page code updates at screensaver restart:** the TV WebView loads fresh HTML/JS
  when the dream starts. The current page has **no periodic `state.json` poll and
  no version-triggered reload**; bumping `version` is diagnostic only (still
  carried in state/settings/heartbeat/SSE for compatibility). The optional
  `reload` ephemeral event (admin **Reload screens** button, `POST
  /api/admin/reload`, or `publish-test?reload=1`) forces a full page reload on
  active SSE clients without waiting for a restart; it is not sent on every
  publish and does not replay to disconnected screens.
- **Preview workflow:** the main site "Screen Savers" section links the live
  screensaver/admin and the separate test screensaver
  (`/screensavers/christmas-preview/`) and Test Admin
  (`/screensaver-admin/test/`). Edit settings/messages in Test Admin or edit
  preview HTML/CSS/JS in `public/screensavers/christmas-preview/index.html`; Test
  Admin and the preview page use preview APIs/SSE only. Live Admin is separate and
  live-only. When the owner asks the assistant to publish test to live, the
  assistant calls `POST /api/admin/publish-test` (HTML/media + publishable
  content; preserves live-admin message/settings; optionally `?reload=1` to also
  force a live client reload) and/or `POST /api/admin/copy-settings` (settings
  only, explicitly requested). Live TVs see
  content/settings changes via SSE immediately and new HTML on their next page
  load/restart, or immediately via the optional reload event. Existing pages
  must already contain the `reload` handler to respond.
- **Current pets variant (live and preview; published smooth edition):**
  `public/screensavers/christmas/index.html` and
  `public/screensavers/christmas-preview/index.html` both serve the smooth pets
  scene; preview adds the preview badge, preview APIs/SSE, and separate storage
  keys. All dogs are the 8 **Vinish dogs** (`DOG_BREEDS`: golden-retriever,
  german-shepherd, siberian-husky, dalmatian, beagle, corgi, dachshund, pug;
  `media/dog-vinish-*.png`, 12×6 atlas of 352×272 cells, ground line y=260).
  Two distinct breeds are randomly seeded per load; species caps derive from the
  admin `maxAnimals` setting (about half dogs, up to 2 big cats, rest dogs);
  animations are idle/walk/trot/run/sit/bark (6/8/12/14/6/10 fps). States walk/trot/zoom move
  at 24–36 / 52–72 / 100–145 px/s; leaving runs off; clip changes use a ~60ms
  crossfade and eased velocity (`vx`). The German shepherd sit row is shifted
  63 px down (clipped to its cell) because its source pose sits too high. All
  cats are disabled (`CAT_BREEDS = []`, `catLimit() = 0`). Big cats are Vinish
  tigers, white tigers, and **lions** (`media/bigcat-vinish-lion.png`, rendered
  from the Vinish wildlife lion GLB; `media/bigcat-vinish-tiger.png` and
  `bigcat-vinish-white-tiger.png`). `bigCatLimit()` is at most 2, derived from
  `maxAnimals`; seed order `[lion, tiger, white-tiger, lion]` gives lion +
  tiger at the default max 4. `lie`/`sit` use idle frames; the lion roar row is
  idle with a synthetic head-lift, and trot replays walk frames faster.
  `minAnimals` (default 2, 0–20) and `maxAnimals` (default 4, 1–20) control the
  active `dogs + cats + bigCats` range (leaving animals do not count): seeding
  picks between them, arrivals/rescues gate on that range, and every animal
  has a random stay timer (dogs 12–32 s, big cats 18–48 s) after which it runs
  off-screen and a new one can enter. A departure while at `minAnimals`
  immediately spawns a replacement (same species when possible, different
  breed where available), so the active count stays within the selected range
  while the cast randomly changes. Saving a changed `minAnimals`/`maxAnimals`
  broadcasts a `settings` SSE event and the page adjusts the live cast in
  place without reseeding: excess animals (beyond each species limit/new max)
  run off, and if the active count is below the new min, replacements are
  spawned at once; existing animals that fit the new range stay put.
  No pixel dog/cat/lion sheets are preloaded or drawn. Vinish dog/big-cat
  sheets are lazy-loaded per breed on first use (no bulk preload of all 11
  sheets), and `pruneUnusedSprites()` releases unreferenced cached image
  elements when animals leave or the scene reseeds; draw order uses a reused
  `drawables` array instead of per-frame wrapper allocations. Both pages set
  `PIXEL_ART_STYLE = false`, so the sky, sun/moon, hills, meadow, and foreground
  grass use the smooth gradient/vector renderers (`drawSky`, `drawHills`,
  `drawMeadowDetails`, `drawForegroundGrass`). Smooth animals draw with image
  smoothing enabled. Source and credit (CC BY 4.0, required): bottom-left credit
  link in both pages and `media/CREDITS-vinish-{dogs,big-cats,lion}.txt` in both
  `christmas/` and `christmas-preview/`. Repeatable add-animal workflow: skill
  `/root/git-repos/Personal-Notes-Repo/.opencode/skills/add-screensaver-animal/SKILL.md`
  (alpha/ground sheet checker, GLB-to-sheet renderer, preview smoke test).
  Content messages (`headline`/`subtext`), reminders, SSE, and admin APIs are
  retained. The `#birthdayPreview` decorative-letter overlay engine remains,
  but its `lines` array is empty (the `#newyearPreview` overlay was removed);
  add future messages as `{ className, words: [...] }` entries in **both**
  pages. Earlier pixel-art pets/winter-tree variants remain in git history
  (winter tree at `a83a006`, chicken at `dbec60c`).
  Both pages ignore server `objectDefinitions` and the old tree settings.
  In live mode only (`!PREVIEW_MODE`), the page schedules a one-time burst of
  four shooting stars diagonally across the upper sky roughly 2–12 s after page
  load (`drawShootingStars`), then never repeats until reload; preview omits it.
  **Interactive controls (live and preview):** there is no camera pan or scale.
  Select enters selection mode (highlighted candidate nearest screen center is
  frozen in `idle`, with a subtle translucent pulsing ground ring drawn beneath
  the animal plus a softer arrow and breed label above; Left/Right
  cycles on-screen active animals using a frozen candidate list; Select confirms;
  Down cancels). While controlling: Left/Right starts walking in that direction;
  same direction again runs (run stays run); opposite direction brakes — run
  becomes walk, then walk becomes idle/stop; pressing a direction from idle/sit
  starts walking that way. Up stands to `idle`; Down from moving goes straight
  to the first rest pose (sit; big cats then cycle sit -> lie -> idle, dogs
  sit -> idle); the HUD shows the current controlled state. Select releases the
  animal back to ambient with a fresh stay timer. Walking/running into a screen
  edge keeps the animal at the margin and scrolls the camera/world in that
  direction at its movement speed (both left and right). Controlled animals
  count in min/max and are exempt from automatic turnover/range trimming unless
  their species cap forces release. Keyboard uses arrows + Enter/Space; browser tap/click anywhere (except
  links) triggers Select; the Android TV APK forwards D-pad and maps
  DPAD_CENTER/ENTER to `select`.
  Earlier variants remain in git: chicken at commit `dbec60c` and winter tree
  at `a83a006`. Restore page files with
  `git checkout <commit> -- public/screensavers/christmas/index.html public/screensavers/christmas-preview/index.html`.
- **Live data uses SSE:** `event: content` (headline/subtext/items/reminders) and
  `event: settings` (settings + reset flag + `settingsRevision`). SSE connects on
  page load and in the event of a drop the page falls back to `/api/content`
  every 60s; heartbeats every 60s return both `content` and `settings` snapshots.
  The page also fetches `/api/settings` + `/api/content` once on load.
- Stale settings revisions are ignored; a local-storage reset at a given settings
  revision runs once. SSE clients auto-reconnect with `retry: 3000`; server sends
  `: ping` every 15s; offline/asleep clients catch up on reconnect/heartbeat.
- **Transitional legacy path:** `public/screensavers/christmas/state.json` and its
  ~700s poll are kept only for the old TV page that may still be loaded. The
  compatibility mirror is still rewritten on settings/content saves (version
  preserved), but not on reminder changes. Once the TV has restarted with the new
  page, the mirror/poll compatibility path and `pollSeconds` field can be retired.
- Static page, state, and admin responses are `no-store`; preview responses are
  also `no-store`; media under `screensavers/christmas/media/` is cached for 7
  days.

## Rendering, input, and TV app

- Canvas draws a local-time sky: sun arcs left→right 06:00–18:00, moon arcs
  left→right 18:00–06:00; keyframed palettes vary brightness/tint from deep
  night-blue through warm sunrise/sunset to bright daytime blue. Stars fade in at
  night; snow, hills, trunks, and foliage dim at night; tree ornaments glow.
  Background-image (`items`) mode still works and skips the drawn sky/body.
- Controls: keyboard/TV D-pad and mobile edge taps (left/right edges = camera;
  top/bottom edges = tree height); center taps and mouse clicks ignored. Scene and
  control settings persistence code uses `localStorage` (`tvs-screensaver:scene:v1`,
  `tvs-screensaver:settings:v1`) but is disabled by default via
  `LOCAL_PERSISTENCE_ENABLED = false`; `resetLocalStorage` still clears saved keys
  and reseeds when requested.
- Tree culling uses `offscreenTreeMargin`; spawning rejects candidates within
  ±8% of screen width once `treeDensity` trees are nearby.
- Android TV Daydream APK source lives at `apps/tv-screensaver/` (committed). The
  built debug APK is local/gitignored at
  `apps/tv-screensaver/app/build/outputs/apk/debug/app-debug.apk` and staged on
  home-pc as `C:\Users\deploy-bot\tv-screensaver-app-debug.apk`. The app is a
  WebView shell loading `https://filler03.duckdns.org/screensavers/christmas/`;
  the page itself is not embedded in the APK. Version 1.1 maps D-pad
  Left/Right/Up/Down plus Select (`KEYCODE_DPAD_CENTER`/Enter/Numpad Enter) to
  `window.tvScreensaverKey`.

### Remote TV power and screensaver control

The TV is an Android TV device at `192.168.68.104:5555` on the home LAN (not a
tailnet device). The VPS controls it through `home-pc` over Tailscale, using
home-pc's ADB binary at `C:\Users\deploy-bot\adb-tools\adb.exe`. The ADB server
does not survive an SSH session, so `adb connect` and the action must run in the
same `ssh` command. Through `ssh home-pc-restricted` (Windows `cmd.exe`), use
`shell -t` for `input`; without it, `input` can fail with
`Input redirection is not supported`. The "Remote PTY will not be allocated"
warning is harmless and the command still runs.

- **Turn TV off (sleep):**
  ```bash
  ssh home-pc-restricted 'C:\Users\deploy-bot\adb-tools\adb.exe connect 192.168.68.104:5555 && C:\Users\deploy-bot\adb-tools\adb.exe -s 192.168.68.104:5555 shell -t input keyevent 223'
  ```
  `223` = `KEYCODE_SLEEP`. Verified result: `mWakefulness=Asleep`,
  `mScreenState=OFF`, `mCurrentDreamName=null`. Prefer this over `26`
  (`KEYCODE_POWER`), which toggles rather than explicitly sleeping.
- **Turn TV on (wake):**
  ```bash
  ssh home-pc-restricted 'C:\Users\deploy-bot\adb-tools\adb.exe connect 192.168.68.104:5555 && C:\Users\deploy-bot\adb-tools\adb.exe -s 192.168.68.104:5555 shell -t input keyevent 224'
  ```
  `224` = `KEYCODE_WAKEUP`. Verified result: `mWakefulness=Awake`,
  `mScreenState=ON`. Waking does **not** start the screensaver.
- **Turn on the screensaver after waking:** launch the TV's Screen saver settings
  and activate **Start now**:
  ```bash
  ssh home-pc-restricted 'C:\Users\deploy-bot\adb-tools\adb.exe connect 192.168.68.104:5555 && C:\Users\deploy-bot\adb-tools\adb.exe -s 192.168.68.104:5555 shell am start -S -a android.settings.DREAM_SETTINGS'
  sleep 2
  ssh home-pc-restricted 'C:\Users\deploy-bot\adb-tools\adb.exe connect 192.168.68.104:5555 && C:\Users\deploy-bot\adb-tools\adb.exe -s 192.168.68.104:5555 shell -t input tap 560 426'
  ```
  The tap is the **Start now** row on the 1920x1080 settings screen. Verified
  result: `mWakefulness=Dreaming`, `mScreenState=ON`, and
  `mCurrentDreamName=ComponentInfo{com.example.tvscreensaver/com.example.tvscreensaver.ScreensaverDreamService}`.
  If the layout differs, dump the UI with `uiautomator dump /sdcard/ui.xml` and
  locate the **Start now** bounds before tapping. `cmd dreams start-dreaming`
  is not usable here (no shell command implementation / requires root).
- **Read-only state check:**
  ```bash
  ssh home-pc-restricted 'C:\Users\deploy-bot\adb-tools\adb.exe connect 192.168.68.104:5555 && C:\Users\deploy-bot\adb-tools\adb.exe -s 192.168.68.104:5555 shell dumpsys power | findstr /C:mWakefulness= && C:\Users\deploy-bot\adb-tools\adb.exe -s 192.168.68.104:5555 shell dumpsys display | findstr /C:mScreenState= && C:\Users\deploy-bot\adb-tools\adb.exe -s 192.168.68.104:5555 shell dumpsys dreams | findstr /C:mCurrentDreamName'
  ```

## Seasonal objects (`objectDefinitions`)

Content includes an `objectDefinitions` array. If the stored content omits it,
the default is **trees only**:
`[{ id:"tree", kind:"tree", enabled:true, spawnsPerMinute:25, maxActive:44, densityLimit:null }]`.

Update it through `POST/PUT /api/content` with the Bearer content token, e.g.
`{ "objectDefinitions": [ treeDef, pumpkinDef ] }` (max 30 definitions, unique
IDs, at most one `kind:"tree"`; empty array = no objects). Every update bumps
content revision, mirrors to legacy `state.json`, and is pushed over SSE; the
page applies it live without reload.

| Field | Applies to | Range / default | Meaning |
|---|---|---|---|
| `id` | all | 1–40 `A-Za-z0-9_-` | Stable type ID stored in scene objects |
| `kind` | all | `tree` or `sprite` | Procedural tree renderer or image sprite |
| `enabled` | all | boolean, default `true` | Disabled/absent clears that type’s existing objects and stops spawns |
| `spawnsPerMinute` | all | 0–240; tree 25, sprite 2 | Average new spawn rate; interval = 60/rate with scatter; 0 = no new spawns |
| `maxActive` | all | integer 1–200; tree 44, sprite 8 | Per-definition simultaneous cap |
| `densityLimit` | all | integer 0–50; sprite 2; tree null | Max same-definition objects within ±8% screen width; 0 = no local check; tree `null` falls back to admin `treeDensity` |
| `assetUrl` | sprite | required, `/path` or `http(s)://…` | Image to preload/draw; failed assets don’t spawn |
| `scaleMin` / `scaleMax` | sprite | 0.01–2, default 0.08–0.14 | Image height as fraction of viewport height (min ≤ max) |
| `groundYMin` / `groundYMax` | sprite | 0.4–0.98, default 0.82–0.9 | Ground anchor y-fraction range |
| `lifetimeSeconds` | sprite | 0–86400, default 0 | 0 = stays until culled; otherwise expires (fades out over `fadeInSeconds`) |
| `fadeInSeconds` | sprite | 0–10, default 0.6 | Fade-in and expiry fade duration |
| `opacity` | sprite | 0.05–1, default 1 | Draw opacity |

Example future pumpkin definition:

```json
{
  "id": "pumpkin",
  "kind": "sprite",
  "enabled": true,
  "spawnsPerMinute": 8,
  "maxActive": 6,
  "densityLimit": 2,
  "assetUrl": "/screensavers/christmas/media/pumpkin.png",
  "scaleMin": 0.05,
  "scaleMax": 0.09,
  "groundYMin": 0.82,
  "groundYMax": 0.9,
  "lifetimeSeconds": 0,
  "fadeInSeconds": 0.6,
  "opacity": 1
}
```

Trees remain procedural so current scenes are unchanged. Sprites are preloaded
images sorted with trees by ground depth; objects and their ages persist in the
scene localStorage (`objects`, `nextSpriteId`). Removing/disabling the tree
definition clears existing trees and prevents re-seeding; including both tree
and pumpkin definitions spawns them independently by their own rates. Adding a
new seasonal type later needs only an asset file + definition (no page-code
change).

## Reset Local Storage flow

1. Admin checks the box and saves; SQLite gets `resetLocalStorage: true`, the flag
   is pushed via `event: settings` to connected pages, and the panel polls
   `/api/state` every 2 seconds.
2. On receipt (or reconnect heartbeat/settings snapshot), the screensaver calls
   `localStorage.clear()` (preserving device ID/schema marker), resets
   camera/height/tree state, seeds a fresh scene, then sends
   `/api/device/ack` (`kind: reset`) and `/screensaver-admin/api/ack-reset`.
3. The API clears the flag (in SQLite and the legacy state mirror), broadcasts the
   updated settings snapshot, and the panel sees `false` and unchecks the checkbox
   automatically.

## Operations

```bash
# Unit file lives with the app
sudo install -m 0644 apps/tv-screensaver-admin/screensaver-admin.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now screensaver-admin
sudo systemctl restart screensaver-admin
systemctl status screensaver-admin
journalctl -u screensaver-admin -n 30 --no-pager
curl -sS http://127.0.0.1:3500/health
```

State writes are stored in SQLite; settings/content saves also mirror the flat
state to the tracked `state.json` for old TV clients until the page is updated.
For local testing override `DATA_DIR`, `STATE_FILE`, `PORT`, and optionally
`CONTENT_TOKEN` (otherwise a temp token file is created).
