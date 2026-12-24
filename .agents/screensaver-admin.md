# Screensaver Admin

The Christmas TV screensaver at `/screensavers/christmas/` is configured through
`/screensaver-admin/` and `public/screensavers/christmas/state.json`.

## Access

- **URL:** `https://filler03.duckdns.org/screensaver-admin/`
- **Auth:** none currently, by explicit owner request. Anyone with the URL can edit
  the screensaver state file; it is not a general-purpose admin panel.
- The filler homepage "Screen Savers" section links both the screensaver and this
  panel.
- The action toolbar (Reload, Reset to defaults, Save settings) is sticky so Save
  stays visible while scrolling. Reset to defaults fills the form with the default
  values (and unchecks reset-local-storage); click Save settings to apply them.

## Service

`apps/tv-screensaver-admin/server.js` is a zero-dependency Node HTTP service:

- Binds `127.0.0.1:3500`, systemd unit `screensaver-admin.service` (runs as
  `deploy-bot`).
- Serves the panel from `apps/tv-screensaver-admin/public/index.html` at `/`.
- Reads/writes `/root/Users/FILLER-SITE-IO/public/screensavers/christmas/state.json`
  atomically, writing a temp file in the same directory then renaming it.
- All responses use `Cache-Control: no-store, no-cache, must-revalidate`.
- Nginx route `/screensaver-admin` → `127.0.0.1:3500` is registered in the deploy
  bot's `domainMappings["filler03.duckdns.org"].routes` registry; nginx is
  regenerated with the registry's `applyDomains` path rather than hand-editing
  `deploy-bot-sites.conf`.

### API

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/state` | Return current `state.json` |
| `POST` / `PUT` | `/api/state` | Validate and merge allowed settings + `resetLocalStorage` |
| `POST` | `/api/ack-reset` | Clear `resetLocalStorage` after the TV clears local storage |
| `GET` | `/health` | `{ "ok": true }` |

Only the settings below plus `resetLocalStorage` are accepted; other state fields
(`version`, `headline`, `items`, etc.) are preserved.

## Settings (also loaded on every poll)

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
| `pollSeconds` | `600` | 5–3600 | State poll interval in seconds (600 = 10 minutes) |
| `resetLocalStorage` | `false` | boolean | One-shot TV local-storage reset request |

Camera speed is signed: left/right move one sensitivity step toward negative/positive,
passing through `0` (still) rather than immediately reversing direction. Existing
trees never shrink when the height multiplier is lowered; they resume growing if it
is raised again.

## Reset Local Storage flow

1. Admin checks the box and saves; `state.json` gets `resetLocalStorage: true` and
   the panel starts polling `/api/state` every 2 seconds.
2. On the next poll the screensaver sees the flag, calls `localStorage.clear()`,
   resets camera/height/tree state, seeds a fresh scene, then `POST`s
   `/screensaver-admin/api/ack-reset`.
3. The API clears the flag in `state.json`; the panel sees `false` and unchecks the
   checkbox automatically.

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

State writes by the panel modify the tracked `state.json` in the working tree.
