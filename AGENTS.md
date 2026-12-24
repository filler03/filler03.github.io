# AGENTS.md

> Master index for AI agents working in this repository.
> Detailed documentation for each area lives in the [`.agents/`](.agents/) folder — start there for specifics.

## What This Repo Is

A GitHub Pages site (`filler03.github.io`) plus companion Node.js multiplayer game servers. The static site hosts single-player HTML5 canvas games, utility tools, and sandbox experiments. The multiplayer servers (basketball, soccer, and the admin-controlled Orbit Live) run on a VPS behind nginx and are linked from the site's homepage.

## Repository Map

```
.
├── public/                  ← GitHub Pages web root (static site)
│   ├── index.html           ← Landing page / game index
│   ├── games/               ← Production single-player games
│   ├── screensavers/        ← Christmas TV screensaver page + legacy state mirror
│   ├── test/                ← Dev/test versions of games
│   ├── sandbox/             ← Experimental / WIP projects
│   └── tools/               ← Standalone utility apps
│
├── apps/                    ← Multiplayer game servers + TV tools (Node.js, run on VPS)
│   ├── basketball/          ← 🏀 2–4 player multiplayer (port 3100)
│   ├── soccer/              ← ⚽ 2-player multiplayer (port 3200)
│   ├── orbit/               ← 🪐 Orbit Live, admin-controlled gravity (port 3400)
│   ├── tv-screensaver/      ← Android TV Daydream screensaver app source
│   └── tv-screensaver-admin/ ← Screensaver admin, SQLite runtime store, SSE/content API (port 3500)
│
├── PATCH_NOTES.md           ← Changelog for multiplayer game-over bug fixes
├── .agents/                 ← Detailed docs for agents (indexed from this file)
└── AGENTS.md                ← You are here
```

## Detailed Documentation Index

| Document | Covers |
|----------|--------|
| [`.agents/overview.md`](.agents/overview.md) | High-level architecture, tech stack, and conventions |
| [`.agents/public-site.md`](.agents/public-site.md) | The `public/` static site — pages, games, tools, sandbox |
| [`.agents/screensaver-admin.md`](.agents/screensaver-admin.md) | TV screensaver admin panel, SQLite runtime store, content/reminder SSE API, device ACKs, and reset flow |
| [`.agents/multiplayer-apps.md`](.agents/multiplayer-apps.md) | The `apps/` multiplayer servers — architecture, files, deployment |
| [`.agents/deployment.md`](.agents/deployment.md) | How to deploy: GitHub Pages for static, nginx + systemd for multiplayer |
| [`.agents/development.md`](.agents/development.md) | Development workflow, testing, and coding conventions |
| [`.agents/specs/context-aware-music-system.md`](.agents/specs/context-aware-music-system.md) | Imported context-aware music taste and song-building spec |
| [`.agents/specs/context-aware-music-system-plan.md`](.agents/specs/context-aware-music-system-plan.md) | Implementation breakdown, review passes, and v0.1 scope |

## Game Guides Index

Per-game write-ups live in [`.agents/games/`](.agents/games/); the canonical list is the [Game Guides table](.agents/public-site.md) in the public-site doc.

## Quick Rules for Agents

1. **No build system for static content.** Files in `public/` are edited directly and pushed to GitHub Pages — no bundler, no package.json, no dependencies.
2. **Zero npm dependencies for multiplayer servers.** `apps/basketball/` and `apps/soccer/` use a hand-rolled WebSocket server (`ws-lite.js`). Don't add dependencies.
3. **Server is authoritative.** All game physics run server-side. Clients are pure renderers. Don't move game logic to the client.
4. **Test before deploying multiplayer changes.** Each app has a `test-server.js` — run it with `node test-server.js`.
5. **Keep static pages deployable without a build step.** Small games/tools should stay single-file HTML, but splitting into multiple files is allowed when it aids maintainability (e.g. Growing Trees is a multi-file game under `games/growing_trees/`). If you split: use classic `<script src>` tags (no ES modules, so pages still open over `file://`), keep all referenced files committed in the same folder, and load shared state before the modules that use it.
6. **Report the current branch.** Whenever you make (or are about to make) edits in this repo, tell the user which git branch you are currently on (e.g. `git branch --show-current`).
7. **Never launch long-lived processes (local server, headless Chrome) directly in the shell tool — it blocks until timeout, and `pkill` hangs too.** Launch detached in a subshell (`(setsid … &)`) and kill by PID (`pgrep` + `kill -9`). Details in `.agents/development.md`.
