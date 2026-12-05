# Orbit Live · Admin Gravity

A single-player take on the **Orbit** gravity sandbox
(`public/games/orbit/orbit.html`) with an admin who can drop custom emoji into a
live session. You fling objects around one central planet; normally each object
is a 🌕 moon, a ☕ coffee, or a 🍩 donut.

It is a self-contained Node app with **zero runtime dependencies**. The game
runs entirely in the browser, so **playing needs no server connection at all**;
the server only keeps a lightweight session list and relays traffic while an
admin is actively controlling a session.

## How it plays

- Open `/orbit-live/` and you're **already playing** — no login, no lobby, no
  session code. The simulation is local, so it keeps going and survives the phone
  backgrounding the tab or the page being reloaded (the session id and objects are
  restored).
- Drag on the starfield to fling an object.
- **Admin:** open `/orbit-live/admin/` (the **Admin** button on the site index
  links here). Log in with the password (`DINO` by default) to see the live
  single-player sessions. Choose **Control** on one, type an emoji, then press
  **1 / 3 / 5 / 10 / 20** to queue that many. Queue as many batches as you like
  (the current queue is always visible); each batch produces that emoji for its
  count, then the next batch begins, and finally it falls back to random. A row of
  **recently used emoji** buttons above the controls fills the emoji field for
  quick reuse — those are saved on the server and load in future admin sessions.
  The player is only ever sent the current batch, so queued emoji stay a surprise.
  Objects created from an admin-queued emoji spawn **1.5× larger** than normal.
  Type a non-emoji or an inappropriate symbol and the **server** rejects it.
- **Player away (30s grace).** If the player's relay drops while an admin is
  controlling, the session (including the queue) stays open for 30 seconds. A
  player who comes back with the same stored session id inside that window is
  reattached to the **same** session. If not, the session ends, the admin sees
  **Player has left.**, and reopening the game creates a brand-new session.
- **Quit** ends the session (server-side too) and takes you back to the site
  index; returning starts a fresh session.
- No player counts are tracked — each session is one player, with the admin
  optionally attached. The admin session picker is centred on screen.

## Architecture

- **Local single-player sim.** Physics runs in the browser at 60 Hz and matches
  the legacy game exactly: it works in **screen pixels** (planet at the viewport
  centre, the same `G`/mass/radii, drag velocity in px/s), so orbits feel identical
  at any screen size. Sessions persist their id + objects in `localStorage` (plus a
  rolling save), so switching apps or reloading doesn't lose the game. An admin
  viewing a session letterboxes that player's screen onto their own (the player
  sends its screen size/planet position with every state frame). Taps in the black
  surround outside the player's board clamp to the board edge.
- **Player-away grace.** When a controlled player's relay drops, the server holds
  the session and queue for `PLAYER_AWAY_MS` (default 30s). A heartbeat or relay
  reattach inside the window cancels the countdown; otherwise the server sends
  `session-ended` (`reason: player-left`), tombstones the id (so a stale stored id
  cannot revive it), and the admin returns to the picker.
- **HTTP presence, not a socket.** The player page sends a tiny heartbeat
  (`POST /api/session/ping`) every couple of seconds so admins can see the session.
  Playing alone opens **zero WebSockets**.
- **On-demand relay.** Only when an admin chooses **Control** does a WebSocket open
  on either side (`/ws`): the player streams state to the admin and the admin sends
  emoji batches / taps / clear back. If a socket drops (phone app-switch), it
  reconnects automatically on focus/visibility/online, and the server holds an
  admin's control + queued emoji for a 30 s grace period. An intentional **Stop
  controlling** releases immediately, closing the player's socket and clearing the
  queue.
- **Admin over HTTP.** Login and the session list are HTTP (`/api/admin/login`,
  `/api/admin/sessions`); the admin page also opens no socket until it controls a
  session.
- **Emoji queue (admin-only).** The server keeps a queue of `{emoji, count}`
  batches. Only the active batch is sent to the player; when it's used up the next
  one is promoted silently. The admin UI is a compact top bar: a tiny session
  id/status line, a row of recent-emoji quick buttons, an emoji field with
  1/3/5/10/20 queue buttons and stop, and a persistent queue list. Recents are
  stored server-side (`/var/lib/orbit-live/recent-emojis.json` via StateDirectory)
  and load in future admin sessions. The player's screen has no queue/policy
  indicator at all.
- **Emoji safety.** `emoji.js` validates on the server: it must be exactly one
  emoji grapheme (no words/URLs/control characters) and must not be on the
  inappropriate/NSFW blocklist.

### Files

| File | Purpose |
|------|---------|
| `server.js` | Static server + session HTTP API + WebSocket upgrade + heartbeat |
| `ws-lite.js` | Dependency-free WebSocket server (shared with soccer/basketball) |
| `rooms.js` | Session registry, admin auth/listing, on-demand WS relay, emoji queue |
| `emoji.js` | Single-emoji validation + inappropriate blocklist |
| `public/index.html` | The entire client: local game + `/admin` console, all inline |
| `test-server.js` | End-to-end test of the HTTP API + relay + policy + away grace (86 checks) |
| `orbit-mp.service` | systemd unit (port 3400, runs as `www-data`) |

## Run it locally

```bash
cd apps/orbit
node server.js            # http://localhost:3400 (admin at /admin/)
node test-server.js       # 86 checks; exits 0 on success
```

`PORT`, `HOST`, `ADMIN_PASSWORD`, `PLAYER_AWAY_MS` (default 30000), and
`ADMIN_GRACE_MS` are environment overrides.

## Deploy (VPS · nginx + systemd)

1. Install the unit and start it:

   ```bash
   sudo install -m 0644 apps/orbit/orbit-mp.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl enable --now orbit-mp
   ```

2. Route `/orbit-live/` to port 3400. In this repo the nginx drop-in is managed by
   the deploy bot's domain registry; add the route in **Settings → Web / nginx**
   (or via the `domainMappings` registry) with:

   ```
   /orbit-live  →  127.0.0.1:3400
   ```

   The generated block proxies with the WebSocket upgrade headers and strips the
   `/orbit-live` prefix, so Node sees `/`, `/api/...` and `/ws`.

3. Health check: `curl http://127.0.0.1:3400/health` →
   `{"ok":true,"sessions":…}`. Visit `/orbit-live/` to play and
   `/orbit-live/admin/` for the admin console.

The client derives its API and socket URLs from the page path, so it works both at
the site root and under the `/orbit-live/` prefix (including `wss://` over HTTPS).

## Notes

- Admin password defaults to `DINO`; change it with `Environment=ADMIN_PASSWORD=…`
  in the systemd unit.
- Sessions are single-player. Idle sessions (no heartbeat for 5 minutes) are
  hidden from the admin list so closed tabs don't linger; a returning player
  re-registers with the same saved session id on its next heartbeat. A session an
  admin is actively controlling always stays visible.
- Only one player connection per session id is kept; opening the same saved
  session in a second tab replaces the first.
