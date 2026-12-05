# Multiplayer Apps (`apps/`)

Three real-time multiplayer game servers, each a self-contained Node.js application with **zero npm dependencies**.

## Shared Architecture

All three apps follow the same pattern:

- **Server-authoritative** — the Node server runs physics at 60 Hz and streams state to every client over WebSocket. Clients are pure renderers that only send input events.
- **Custom WebSocket** — `ws-lite.js` is a hand-rolled, dependency-free WebSocket server (handshake + framing), copied per app.
- **Reconnect support** — basketball and soccer let disconnected players rejoin within a grace window using a token stored in `localStorage`. (Orbit runs locally and restores its session + objects from `localStorage` after a reload/app-switch.)
- **Room-code matchmaking** — `rooms.js` handles room/session creation, joining, presence, and lifecycle.
- **systemd managed** — each app has a `.service` unit (`basketball-mp.service`, `soccer-mp.service`, `orbit-mp.service`) installed under `/etc/systemd/system/`. The old `ecosystem.config.js` files are legacy pm2 config and unused.

---

## Basketball (`apps/basketball/`) — Port 3100

Two game modes (rooms seat up to 4 players; once everyone is ready the host presses Start):
- **Duel** — turn-based: players take turns in seat order with a shot clock and timed halves
- **Frenzy** — simultaneous: everyone shoots at once over a shared pool of balls (2–10), with bonus time for scoring

### Files

| File | Purpose |
|------|---------|
| `server.js` | HTTP static server + WebSocket upgrade + heartbeat + physics tick |
| `ws-lite.js` | Dependency-free WebSocket server |
| `rooms.js` | Matchmaking, presence, reconnect/resume, match lifecycle |
| `game.js` | Server-side match: physics, scoring, clocks, broadcasts |
| `public/index.html` | The entire game client (HTML + CSS + JS, all inline) |
| `public/manifest.webmanifest` | PWA manifest |
| `test-server.js` | End-to-end test of HTTP + WebSocket protocol |
| `basketball-mp.service` | systemd unit (port 3100, runs as `www-data`) |
| `ecosystem.config.js` | Legacy pm2 config — unused |
| `_relay-backup/` | Previous browser-authoritative version + `REVERT.md` |
| `README.md` | Full architecture and deployment docs |

### Fixed Virtual Court
Everything computed in a **960×540** virtual court, scaled and letterboxed to each device.

---

## Soccer (`apps/soccer/`) — Port 3200

Free-play mode: one shared ball, either player can kick at any time, goals at each end, ball resets to centre only after a goal.

### Files

| File | Purpose |
|------|---------|
| `server.js` | HTTP static server + WebSocket upgrade + heartbeat + physics tick |
| `ws-lite.js` | Dependency-free WebSocket server |
| `rooms.js` | Matchmaking, presence, reconnect/resume, match lifecycle |
| `game.js` | Server-side 3D ball physics, two goals, scoring, clocks |
| `public/index.html` | The entire game client (HTML + CSS + Three.js, all inline) |
| `public/gameover-patch.js` | Drop-in patch for game-over / rematch flow (see `PATCH_NOTES.md`) |
| `public/manifest.webmanifest` | PWA manifest |
| `test-server.js` | End-to-end test (exercises scoring a goal + reconnect) |
| `soccer-mp.service` | systemd unit (port 3200, runs as `www-data`) |
| `ecosystem.config.js` | Legacy pm2 config — unused |
| `README.md` | Full architecture and deployment docs |

### Fixed World Frame
Physics computed in meters: field `x ∈ [-30, 30]`, `z ∈ [-20, 20]`, goals at `x = ±27`. Client renders with **Three.js**.

---

## Orbit Live (`apps/orbit/`) — Port 3400

A single-player, admin-interactive copy of the **Orbit** gravity sandbox
(`public/games/orbit/orbit.html`). Opening `/orbit-live/` starts a **local** game
immediately — no lobby, code, or player count — and the session id + objects are
saved in `localStorage` so it survives reloads, tab discards, and phone app-switching.

- **Play needs no socket.** The page sends a small HTTP heartbeat
  (`POST /api/session/ping`) so the session is visible to admins.
- **On-demand relay.** The **Admin** button on the site index opens
  `/orbit-live/admin/`, where an admin logs in over HTTP (`DINO`), lists live
  sessions, and chooses **Control**. Only then does a WebSocket open on each side:
  the player streams its local state to the admin and the admin sends emoji
  batches / taps / clear back. The admin UI is a compact top bar: session
  id/status line, a row of recently used emoji buttons (server-persisted and loaded
  in future admin sessions), an emoji field with 1/3/5/10/20 queue buttons plus
  stop, and a persistent queue list. Only the active batch is sent to the player,
  so future queued emoji are a surprise. Objects spawned from an admin-queued emoji
  are rendered 1.5× larger (the state frame carries a `big` flag). Leaving control closes the sockets and
  clears the queue.
- **Player away grace.** When a controlled player's relay closes, the server holds
  the session + queue for 30s (`PLAYER_AWAY_MS`). A heartbeat or relay reattach
  inside the window rejoins the **same** session; after it, the server sends
  `session-ended` with `reason: player-left` (admin toast: **Player has left.**),
  tombstones the id, and removes the session so a restart creates a new one.
- **Single-player.** The server tracks no player counts; each session is one
  player with an optional attached admin. The player has a **Quit** control that
  posts `/api/session/bye`, deletes the session (and notifies any controlling
  admin), clears local state, and returns to the site index. Sessions idle for 5 minutes are hidden
  from the admin list (a returning player re-registers); controlled sessions stay
  visible.
- **Drop-tolerant.** The relay auto-reconnects on focus/visibility/online, and the
  server keeps an admin's control + emoji queue for a 30s grace after a socket
  drop. An explicit Stop releases immediately (closes the player socket, clears
  the queue).

### Files

| File | Purpose |
|------|---------|
| `server.js` | Static server + session HTTP API (`/api/...`) + WebSocket upgrade |
| `ws-lite.js` | Dependency-free WebSocket server (copied from soccer/basketball) |
| `rooms.js` | Session registry, admin auth/list, on-demand relay, emoji queue |
| `emoji.js` | Single-emoji (one grapheme) validation + inappropriate blocklist |
| `public/index.html` | The client: local game + `/admin` console (all inline) |
| `test-server.js` | End-to-end test of HTTP API + relay + admin policy (86 checks) |
| `orbit-mp.service` | systemd unit (port 3400, runs as `www-data`) |
| `README.md` | Full architecture and deployment docs |

### Physics / Frame
To behave exactly like the legacy `public/games/orbit/orbit.html`, physics runs
**in the browser in screen pixels** — planet at the viewport centre, the same
`G = 800`, `EARTH_MASS = 5000`, radii (36/6 px), 4 substeps, and drag velocity
`(release - press) * 0.35` px/s. There is no fixed world size for the player; an
admin viewing a remote session letterboxes the player's screen onto theirs using
the `world` metadata sent with each state frame (which the relay now forwards), and
admin taps are clamped to that board's edges. Admin emoji are enforced
server-side (exactly one emoji grapheme, not on the inappropriate blocklist); the
player consumes the active batch's count and echoes it back so the admin sees the
countdown. The player screen shows no queue or policy indicator.

---

## Key Globals (Client-Side)

Basketball and soccer expose these globals (referenced by `gameover-patch.js` and useful for debugging):
- `net` — WebSocket connection state
- `send` — function to send messages to the server
- `connect` — function to (re)open the WebSocket
- `clearSession` — clears saved reconnect token
- `G` — game state object

## Patch Notes

See [`PATCH_NOTES.md`](../PATCH_NOTES.md) in the repo root for the multiplayer game-over bug fix changelog.
