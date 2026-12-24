# Overview

## What This Project Is

This is the source for **filler03.github.io** — a personal site hosting HTML5 games and utility tools, plus Node services running on the VPS (multiplayer game servers, Song Canvas, and the TV screensaver admin/config service).

## Tech Stack

### Static Site (`public/`)
- **HTML5 / CSS / vanilla JavaScript** — no frameworks, no build step
- **Mostly single-file HTML** — some games split into multiple files loaded with classic `<script src>` tags (no ES modules, so pages still open over `file://`); see `development.md` and AGENTS.md rule 5
- **Canvas API** for game rendering
- **CSS Custom Properties** for theming
- **Mobile-first** — viewport meta tags, touch events, `safe-area-inset` for notch support
- Deployed via **GitHub Pages** (push to deploy); the VPS nginx site also serves `public/` and the screensaver at `/screensavers/christmas/`

### Node Services (`apps/`)
- **Node.js** — zero external dependencies
- **Custom WebSocket server** (`ws-lite.js`) — no `ws`, no `socket.io`
- **Server-authoritative physics** at 60 Hz tick rate
- Managed with **systemd**, reverse-proxied through **nginx**
- Basketball **3100**, soccer **3200**, Song Canvas **3300**, Orbit Live **3400**, Screensaver Admin **3500**
- TV Daydream app source lives in `apps/tv-screensaver/`; its WebView loads the filler-site screensaver page; see `screensaver-admin.md` for the admin API, settings, polling/reloads, and rendering

## Design Conventions

- **Dark themes** with gradient accents and glassmorphism effects (exception: Growing Trees intentionally uses a plain white background — see its guide)
- Smooth animations and particle effects in games
- The homepage (`public/index.html`) uses a time-rotating gradient background (red-white-blue, angle based on current second within the minute)
- All games are **mobile-responsive** with both mouse and touch input support

## File Naming

- Production single-player games live in `public/games/<game>/` (a few are single files directly in `games/`, e.g. `football.html`)
- Test/dev versions live in `public/test/<sport>/`
- Each Node app is a self-contained project under `apps/<name>/`; screensaver page/config lives under `public/screensavers/christmas/`
- READMEs exist in each multiplayer app directory with full architecture details; screensaver details are in `screensaver-admin.md`
