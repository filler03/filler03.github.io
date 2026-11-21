# Basketball · Multiplayer

Two-player online basketball. Pick a room code, share it with a friend, and when
you both enter the same code the match starts. Same swipe-to-shoot feel and
scoring (1/2/3) in two modes:

- **Duel** — the classic turn-based game: players alternate, with a shot clock and
  timed halves that swap sides at halftime.
- **Frenzy** — both players shoot at the *same time* over a shared pool of balls
  (an even 2–10, spread across the floor). Grab any resting ball, aim, and shoot;
  while you're aiming, that ball is anchored and protected (the other player can't
  take it and stray balls bounce off it). Balls collide with each other in the air
  and at rest, so you can knock a rival's shot off course. The clock counts *down*,
  but every N combined points adds bonus time. Each player's scoring hoop (their
  own, or either) is a host setting.

It's a single self-contained Node app with **zero runtime dependencies**: one
process serves the game's static files, runs the game simulation, and streams it
to both players over WebSocket. There's nothing to `npm install`.

## How it plays

- One person taps **Play** first — they become the host (Player 1, red) and get
  the settings: a **Mode** toggle (Duel / Frenzy) plus sliders. Duel exposes shot
  clock + half length; Frenzy exposes ball count (even, 2–10), the points-per-bonus
  threshold, the bonus seconds, and a Score-in toggle (own hoop vs. either). Game
  speed and ball bounce apply to both.
- The other enters the same code and joins as Player 2 (blue).
- Swipe to aim and shoot; the longer the swipe, the more power. In **Duel** players
  alternate and the ball stays where it lands. In **Frenzy** you both play at once:
  tap-and-drag a resting ball to grab and aim it, release to shoot (a tap lets it
  go), and there are no turns — just the ticking, bonus-extended clock.

## Architecture (short version)

- **Server-authoritative.** The Node server runs one physics simulation per match
  on a fixed 60 Hz timestep (`game.js`) and streams the ball position + game
  events to *both* players. Each client is a pure renderer: it draws what the
  server sends and forwards only the player's swipe vector (`{t:'shot'}`), which
  the server validates (right turn, ball grounded, speed clamped) before applying.
  Both players see the same latency, nobody's phone can drag the other, and a
  player backgrounding their screen no longer freezes the game.
- **Leave & come back (seamless).** The reconnect token is saved in `localStorage`,
  so a player can close the tab and reopen it within a 2-minute grace window and
  drop straight back in. A drop does **not** pause the match and the opponent is
  **not** notified — the game just keeps going for them. If it becomes the absent
  player's turn, the clocks simply hold (it looks like the opponent is taking their
  time) until they return and resync into the live state. Only if they never come
  back within the grace window does the match end and the opponent get told. The
  **Leave/Exit** buttons still quit deliberately (and clear the saved session).
- **Fixed logical court.** Everything is computed in a 960×540 virtual court and
  then scaled + letterboxed to each device, so a phone and a laptop see the same
  game.
- **Reverting.** The previous browser-authoritative (relay) version is preserved
  in `_relay-backup/` — copy the three files back, `rm game.js`, and restart. See
  `_relay-backup/REVERT.md`.

### Files

| File               | Purpose                                                        |
|--------------------|----------------------------------------------------------------|
| `server.js`        | HTTP static server + WebSocket upgrade + heartbeat + physics tick |
| `ws-lite.js`       | Minimal dependency-free WebSocket server (handshake + framing) |
| `rooms.js`         | Matchmaking, presence, reconnect/resume, match lifecycle       |
| `game.js`          | Server-side match: physics, scoring, clocks, broadcasts        |
| `public/index.html`| The whole game client (HTML + CSS + JS, all inline)            |
| `test-server.js`   | End-to-end test of the HTTP + WebSocket protocol               |
| `_relay-backup/`   | Previous browser-authoritative version + revert instructions   |

## Run it locally

```bash
cd multiplayer/basketball
node server.js
# then open http://localhost:3100 in two tabs and use the same code
```

Set a different port with `PORT`:

```bash
PORT=4000 node server.js
```

Run the test suite (spawns the server on a test port, exercises HTTP + the full
WebSocket protocol, then exits):

```bash
node test-server.js
```

## Simplest deploy: link straight to the port (no nginx)

You don't strictly need nginx. Run the app as a systemd service on its port and open
that port on the firewall, then link to `http://your-domain:3100/` from your site:

```bash
sudo install -m 0644 basketball-mp.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now basketball-mp
sudo ufw allow 3100/tcp
```

The reverse proxy below is the tidier option if your site is served over HTTPS (it
keeps everything same-origin `https`/`wss`). See `DEPLOY.md` for the tradeoffs.

## Deploy on the VPS (nginx + systemd, optional)

This is built to live inside your existing site at `multiplayer/basketball/` and
be reverse-proxied under `/multiplayer/basketball/` on your domain. Because the
page and the socket share an origin, an `https://` page automatically gets a
`wss://` socket — no mixed-content issues.

**1. Install and start the systemd unit:**

```bash
cd /path/to/your-site/multiplayer/basketball
sudo install -m 0644 basketball-mp.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now basketball-mp   # port is set to 3100 in the unit
```

Update `ExecStart=` in `basketball-mp.service` if your Node binary is at a different path.

(Pick any free port; match it in the nginx block below.)

**2. Add this location block inside your site's `server { ... }` in nginx:**

```nginx
location /multiplayer/basketball/ {
    proxy_pass http://127.0.0.1:3100/;   # trailing slash strips the path prefix
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_read_timeout 3600s;            # don't cut idle WebSockets
}
```

The trailing slash on both `location` and `proxy_pass` means Node sees clean
paths (`/`, `/ws`, `/health`). The `Upgrade`/`Connection` headers are what let
the WebSocket through — without them the game will load but never connect.

**3. Reload nginx:**

```bash
sudo nginx -t && sudo systemctl reload nginx
```

Then visit `https://your-domain/multiplayer/basketball/`.

`GET /health` returns `{"ok":true,...}` for uptime checks / your watchdog.

## Link it from your site

Add a link on your site's index, e.g.:

```html
<a href="/multiplayer/basketball/">🏀 Basketball · Multiplayer</a>
```

## Notes / scope

- **Reconnect:** if a socket drops mid-game (brief network blip, phone sleep),
  the other player pauses and both auto-reconnect within a 45-second window, then
  resume where they left off. A full browser *reload* returns you to the menu
  (re-enter the code to rejoin if the window hasn't expired).
- **Rematch:** either player can trigger a rematch from the final screen.
- Ports/settings are the host's; they're locked once the match begins.
