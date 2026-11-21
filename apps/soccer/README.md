# Soccer · Multiplayer

Two-player online soccer with **a goal at each end**. Pick a room code, share it
with a friend, and when you both enter the same code the match kicks off. It's a
networked, server-authoritative port of the single-player 3D soccer game — same
swipe-to-kick feel, now competitive: one shared, always-live ball that either
player can kick at any time, a goal at each end, a running match clock, and a
winner. The ball only resets to the centre spot after a goal.

It's a single self-contained Node app with **zero runtime dependencies**: one
process serves the game's static files, runs the match simulation, and streams it
to both players over WebSocket. There's nothing to `npm install`.

## How it plays

- One person taps **Play** first — they become the host (Player 1, red) and get
  sliders for kick power, match length, and ball bounce.
- The other enters the same code and joins as Player 2 (blue).
- **No turns.** There's one shared ball, live the whole match, and *either*
  player can kick it at any moment: swipe up through the ball toward the goal
  you're attacking — longer, faster swipes hit harder. Loft it and place it
  inside the 7.3 m goal ~27 m away.
- Whichever goal the ball crosses into scores for whoever is attacking that goal,
  so knocking it into your own net hands the point to your opponent.
- The ball is **not** recentred between kicks — it keeps rolling wherever it
  lies. It only resets after a goal: the screen flashes **GOAL**, the ball is
  held for a beat, then it returns to the centre spot and play continues.
- The banner behind each goal is coloured for the player attacking it, so you
  always know which way you're shooting (Player 1 attacks the right goal, Player
  2 the left). Most goals when the match clock runs out wins.

## Architecture (short version)

This is the same design as the basketball multiplayer app, applied to soccer.

- **Server-authoritative.** The Node server runs one 3D physics simulation per
  match (`game.js`) on the server's tick and streams the ball position + game
  events to *both* players. Each client is a pure renderer: it draws what the
  server sends and forwards only the player's kick vector (`{t:'kick',vx,vy,vz}`),
  which the server validates (speed clamped, plus a light per-player anti-spam
  cooldown) before applying. Both players see the same latency, nobody's phone can drag the other,
  and a player backgrounding their screen doesn't freeze the game.
- **Two goals, one physics engine.** The pitch plays down its long (x) axis with a
  goal at each end facing inward. Posts, crossbar, nets, wall bounces, and
  goal-line detection are all computed on the server in world coordinates,
  parameterised by which end. The client scene mirrors the exact geometry.
- **Leave & come back (seamless).** The reconnect token is saved in `localStorage`,
  so a player can close the tab and reopen it within a 2-minute grace window and
  drop straight back into the live match. A drop does **not** pause the match and
  the opponent is **not** notified — the game clock simply holds while a player is
  away, then resumes once they return and resync. Only if they never come back
  within the grace window does the match end. **Leave/Exit** quit deliberately.
- **Fixed world (meters).** Everything is computed in a shared world frame
  (field `x∈[-30,30]`, `z∈[-20,20]`, goals at `x=±27`) so a phone and a laptop
  see the same match, and the client renders it with Three.js.

### Files

| File               | Purpose                                                           |
|--------------------|-------------------------------------------------------------------|
| `server.js`        | HTTP static server + WebSocket upgrade + heartbeat + physics tick |
| `ws-lite.js`       | Minimal dependency-free WebSocket server (handshake + framing)    |
| `rooms.js`         | Matchmaking, presence, reconnect/resume, match lifecycle          |
| `game.js`          | Server-side match: 3D ball physics, two goals, scoring, clocks    |
| `public/index.html`| The whole game client (HTML + CSS + Three.js JS, all inline)      |
| `test-server.js`   | End-to-end test of the HTTP + WebSocket protocol (scores a goal)  |

## Run it locally

```bash
cd apps/soccer
node server.js
# open http://localhost:3200 in two tabs and use the same code
```

Set a different port with `PORT`:

```bash
PORT=4000 node server.js
```

Run the test suite (boots the server in-process, drives the full WebSocket
protocol including a scored goal + reconnect, then exits):

```bash
node test-server.js
```

## Simplest deploy: link straight to the port (no nginx)

Run it as a systemd service on its port and open that port on the firewall, then link
to `http://your-domain:3200/` from your site:

```bash
sudo install -m 0644 soccer-mp.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now soccer-mp
sudo ufw allow 3200/tcp
```

The reverse proxy below is the tidier option if your site is served over HTTPS
(it keeps everything same-origin `https`/`wss`).

## Deploy on the VPS (nginx + systemd)

Built to live inside your existing site at `apps/soccer/` (or wherever you keep
the bots) and be reverse-proxied under `/multiplayer/soccer/` on your domain.
Because the page and the socket share an origin, an `https://` page automatically
gets a `wss://` socket — no mixed-content issues.

**1. Install and start the systemd unit:**

```bash
cd /path/to/your-site/apps/soccer
sudo install -m 0644 soccer-mp.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now soccer-mp   # port is set to 3200 in the unit
```

Update `ExecStart=` in `soccer-mp.service` if your Node binary is at a different path.

**2. Add this location block inside your site's `server { ... }` in nginx:**

```nginx
location /multiplayer/soccer/ {
    proxy_pass http://127.0.0.1:3200/;   # trailing slash strips the path prefix
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_read_timeout 3600s;            # don't cut idle WebSockets
}
```

The trailing slash on both `location` and `proxy_pass` means Node sees clean
paths (`/`, `/ws`, `/health`). The `Upgrade`/`Connection` headers are what let the
WebSocket through — without them the game loads but never connects.

**3. Reload nginx:**

```bash
sudo nginx -t && sudo systemctl reload nginx
```

Then visit `https://your-domain/multiplayer/soccer/`.
`GET /health` returns `{"ok":true,...}` for uptime checks / your watchdog.

## Link it from your site

```html
<a href="/multiplayer/soccer/">⚽ Soccer · Multiplayer</a>
```

## Notes / scope

- **Kick power** scales how hard swipes hit; if the goal feels too far, nudge it up.
- **Rematch:** either player can trigger a rematch from the final screen.
- The host's settings are locked once the match begins.
- This is free play: one shared, always-live ball that **either** player can kick
  at any time, resetting to centre only after a goal. (The basketball app remains a
  turn-based shootout — a different model.)
