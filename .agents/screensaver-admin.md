# Screensaver Admin

The Christmas TV screensaver at `/screensavers/christmas/` is configured through
`/screensaver-admin/` with runtime state in SQLite
(`/var/lib/screensaver-admin/screensaver.db`); `public/screensavers/christmas/state.json`
is a legacy-compatibility mirror for old loaded TV pages.

## Access

- **URL:** `https://filler03.duckdns.org/screensaver-admin/`
- **Auth:** none currently, by explicit owner request. Anyone with the URL can edit
  the screensaver state file; it is not a general-purpose admin panel.
- The filler homepage "Screen Savers" section links both the screensaver and this
  panel.
- The action toolbar (Reload, Reset to defaults, Save settings) is sticky so Save
  stays visible while scrolling. Reset to defaults fills the form with the default
  values (and unchecks reset-local-storage); click Save settings to apply them.

## Service and runtime store

`apps/tv-screensaver-admin/server.js` is a zero-dependency Node HTTP service:

- Binds `127.0.0.1:3500`, systemd unit `screensaver-admin.service` (runs as
  `deploy-bot`). The unit declares `StateDirectory=screensaver-admin` and
  `DATA_DIR=/var/lib/screensaver-admin`.
- **Runtime state is SQLite:** `/var/lib/screensaver-admin/screensaver.db`
  (`kv`, `devices`, `reminders`, `acks` tables). The `state.json` file under
  `public/screensavers/christmas/` is now a compatibility mirror for the old
  static TV client: it is imported into SQLite on first boot, and rewritten on
  settings/content saves (version preserved) but **not** on reminder changes.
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
| `GET` | `/api/state` | none | Flat compatibility state (`meta` + settings + reset + content base fields, no revisions/reminders) |
| `POST` / `PUT` | `/api/state` | none | Update settings + `resetLocalStorage` (legacy admin endpoint); response adds `settingsRevision` + `sseDeliveries` |
| `GET` | `/api/settings` | none | Settings snapshot: meta + settings + `resetLocalStorage` + `settingsRevision` + `serverTime` |
| `POST` / `PUT` | `/api/settings` | none | Validate/update settings + `resetLocalStorage`; returns the settings snapshot + `sseDeliveries` |
| `GET` | `/api/content` | none | Current content snapshot: content fields, `revision`, `updatedAt`, `serverTime`, active `reminders` |
| `POST` / `PUT` | `/api/content` | Bearer content token | Partial content update (`headline`, `subtext`, `mode`, `itemSeconds`, `items`); bumps revision, mirrors base fields to `state.json`, broadcasts SSE |
| `GET` | `/api/events` | none | SSE stream (`text/event-stream`): `retry: 3000`; initial + incremental `event: content` (id/content revision) and `event: settings` (id/`settingsRevision`) snapshots; 15s `: ping` heartbeats |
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
`deviceId`, `name`, `pageVersion`, client IP, user agent, `connectedAt`).
Every content/reminder broadcast and every settings save goes to **all** active
SSE connections; reminders carry `targetDevices` and each page filters locally.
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

- Device ID stored at `tvs-screensaver:device:v1`; storage schema marker
  `tvs-screensaver:schema` = `2` (currently a no-op migration checkpoint).
- On load the page fetches `/api/settings`, `/api/content`, opens
  `EventSource('/screensaver-admin/api/events?deviceId=…')`, and sends a device
  heartbeat immediately, on version change, every 60s, and on online/visible. If
  SSE errors, it falls back to polling `/api/content` every 60s (stopped when SSE
  reconnects). There is no periodic `state.json` poll or page reload on the new page.
- The page listens to both SSE events: `content` updates headline/subtext/items/
  reminders; `settings` applies config/meta/reset through `settingsRevision`
  ordering (stale revisions ignored; reset at a given revision runs once;
  version updates only refresh diagnostics/pageVersion, never reload HTML).
  Heartbeat responses also apply the latest `content` + `settings` snapshots.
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
| `scrollSpeedSensitivity` | `30` | 1–200 | Camera px/s added/subtracted per left/right press |
| `maxScrollSpeed` | `140` | 10–600 | Actual CSS px/s cap on signed camera speed in either direction (no viewport scaling) |
| `treeHeightChangeSensitivity` | `0.25` | 0.05–1 | Tree height multiplier change per up/down press |
| `minTreeMultiplier` | `0.25` | 0.05–2 | Minimum tree height multiplier (must be ≤ max) |
| `maxTreeMultiplier` | `1.5` | 0.1–4 | Maximum tree height multiplier |
| `minTreeStartingSizeFactor` | `0.12` | 0.05–1 | Smallest per-tree initial size factor; full height = factor × multiplier |
| `maxTreeStartingSizeFactor` | `0.28` | 0.05–1 | Largest per-tree initial size factor |
| `treeDensity` | `4` | 1–12 | Max trees allowed within ±8% of screen width before new trees are rejected there |
| `offscreenTreeMargin` | `0.45` | 0–2 | Screen widths beyond the edge before a tree is culled |
| `pollSeconds` | `600` | 5–3600 | Legacy poll interval for the old pre-SSE TV page only |
| `resetLocalStorage` | `false` | boolean | One-shot TV local-storage reset request |

Camera speed is signed: left/right move one sensitivity step toward negative/positive,
passing through `0` (still) rather than immediately reversing direction. Existing
trees never shrink when the height multiplier is lowered; they resume growing if it
is raised again. Starting-size factors only affect newly created trees; full height
is initial factor × height multiplier.

## Page updates, SSE, and polling

- **Page code updates at screensaver restart:** the TV WebView loads fresh HTML/JS
  when the dream starts. The current page has **no periodic `state.json` poll and
  no version-triggered reload**; bumping `version` is diagnostic only (still
  carried in state/settings/heartbeat/SSE for compatibility).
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
- Static page, state, and admin responses are `no-store`; media under
  `screensavers/christmas/media/` is cached for 7 days.

## Rendering, input, and TV app

- Canvas draws a local-time sky: sun arcs left→right 06:00–18:00, moon arcs
  left→right 18:00–06:00; keyframed palettes vary brightness/tint from deep
  night-blue through warm sunrise/sunset to bright daytime blue. Stars fade in at
  night; snow, hills, trunks, and foliage dim at night; tree ornaments glow.
  Background-image (`items`) mode still works and skips the drawn sky/body.
- Controls: keyboard/TV D-pad and mobile edge taps (left/right edges = camera;
  top/bottom edges = tree height); center taps and mouse clicks ignored. Scene and
  control settings persist in `localStorage` (`tvs-screensaver:scene:v1`,
  `tvs-screensaver:settings:v1`); `resetLocalStorage` clears both and reseeds.
- Tree culling uses `offscreenTreeMargin`; spawning rejects candidates within
  ±8% of screen width once `treeDensity` trees are nearby.
- Android TV Daydream APK source lives at `apps/tv-screensaver/` (committed). The
  built debug APK is local/gitignored at
  `apps/tv-screensaver/app/build/outputs/apk/debug/app-debug.apk` and staged on
  home-pc as `C:\Users\deploy-bot\tv-screensaver-app-debug.apk`. The app is a
  WebView shell loading `https://filler03.duckdns.org/screensavers/christmas/`;
  the page itself is not embedded in the APK.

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
