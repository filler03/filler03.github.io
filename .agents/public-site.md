# Public Site (`public/`)

The `public/` directory is the GitHub Pages web root. Everything here is served as static files — no server-side processing.

## Landing Page

- **`index.html`** — Game index / homepage with a two-column grid layout
  - Links to multiplayer games, single-player games, test builds, sandbox experiments, and tools
  - Time-based rotating gradient background (red → white → blue, completes one revolution per minute)
  - Orange-accented links for multiplayer entries

## Games (`public/games/`)

Self-contained HTML games using the Canvas API. Most are single-file; Growing Trees is split into JS modules under its own folder (see note below):

| Path | Game | Notes |
|------|------|-------|
| `games/baseball/baseball.html` | Baseball | Single-player |
| `games/basketball/basketball.html` | Basketball | Single-player (the original, pre-multiplayer version) |
| `games/soccer/soccer.html` | Soccer | Single-player |
| `games/football.html` | Football | Single-player, lives directly in `games/` |
| `games/growing_trees/` | Growing Trees | Gesture → synthesized note instrument on a white background (trees removed; see guide below). Multi-file: `index.html` + `js/{app,audio,gesture,ui,main}.js` |
| `games/orbit/orbit.html` | Orbit | Orbital mechanics game |
| `games/worms/worms.html` | Worms | Slither.io-style game with chunk-based exploration |

> **Known issue:** The homepage "Worms" link incorrectly points to `games/orbit/orbit.html` instead of `games/worms/worms.html`.

## Game Guides

Detailed, indexed write-ups for individual games live in [`.agents/games/`](games/):

| Game | Guide |
|------|-------|
| Growing Trees | [`.agents/games/growing-trees.md`](games/growing-trees.md) — freehand gesture→note model (X = time, Y = volume), live/wait playback, tap defaults, HUD, settings, architecture index |

## Test Builds (`public/test/`)

Development versions of games before they go to production:

| Path | Game |
|------|------|
| `test/basketball/basketball.html` | Basketball (test) |
| `test/soccer/soccer.html` | Soccer (test) |

## Screen Savers (`public/screensavers/`)

- **`screensavers/christmas/` (live) and `screensavers/christmas-preview/` (preview):** both pages now run the published smooth pets scene with `PIXEL_ART_STYLE = false` (smooth gradient sky, soft sun/moon, smooth hills/meadow, vector foreground grass) instead of the pixelated background. The page draws from 8 **Vinish dogs** (golden retriever, German shepherd, Siberian husky, dalmatian, beagle, corgi, dachshund, pug; `media/dog-vinish-*.png`, 4224×1632, 12×6 cells of 352×272, ground y=260; animations idle/walk/trot/run/sit/bark, ~60ms clip crossfades/eased velocity) and 2 **Vinish big cats** — tigers, white tigers, and **lions** (`media/bigcat-vinish-lion.png`, rendered from the Vinish wildlife lion GLB; 12×6 cells of 432×272). The scene uses admin settings `minAnimals` (default 2) and `maxAnimals` (default 4), 0–20 and 1–20, applied live over SSE/heartbeat: seeding picks a total between min and max, species limits split that max into dogs + up to 2 big cats (the rest dogs), and arrivals/rescues stay within the active range; animals also come and go on random stay timers (dogs 12–32 s, big cats 18–48 s), with a replacement spawned immediately if a departure would drop below min; saving changed min/max values broadcasts a settings SSE event and the page adjusts the existing cast in place (excess animals run off, missing minimum animals are spawned) without reseeding. Dogs use two distinct random breeds per load; big cats use seed order `[lion, tiger, white-tiger, lion]`; all cats remain disabled (`CAT_BREEDS = []`). No old pixel dog/cat/lion assets are loaded or drawn. All animals are by vinish.dev, CC BY 4.0, with bottom-left page credit and `media/CREDITS-vinish-dogs.txt` / `CREDITS-vinish-big-cats.txt` / `CREDITS-vinish-lion.txt`. The admin `headline`/`subtext` screen message, reminders, SSE, and admin APIs are retained. The preview copy adds `?preview` badge/behavior and separate preview APIs/storage/device keys; preview edits do not touch live until published through the admin API. Earlier pixel-art pets/winter-tree variants remain in git history (winter tree `a83a006`, chicken `dbec60c`). Live mode only (not preview) also schedules a one-time burst of four diagonal shooting stars across the upper sky shortly after page load (`drawShootingStars`), which fades out and does not repeat until the page reloads. Controls: no camera pan or scale; Select (keyboard Enter/Space, browser tap/click, TV remote Select) enters selection mode with the nearest on-screen animal frozen in `idle` and highlighted (ring, arrow, breed label), Left/Right cycles candidates, Select confirms, Down cancels; while controlling, Left/Right starts walking; same direction runs, opposite brakes run->walk->stop; Up stands to idle; Down goes to sit (big cats then lie; HUD shows state); Select releases; reaching a screen edge keeps the animal at the margin and scrolls the world in that direction. Settings `scrollSpeedSensitivity`/`maxScrollSpeed` were removed from server and both admin panels.
- **Admin links:** the homepage "Screen Savers" section links the live screensaver (`/screensavers/christmas/`), live admin (`/screensaver-admin/`), test screensaver (`/screensavers/christmas-preview/`), and Test Admin (`/screensaver-admin/test/`) (Node service; see [`.agents/screensaver-admin.md`](screensaver-admin.md)). The two admin panels are separate with mutual toolbar links (`Test Admin` ↔ `Live Admin`): Live Admin edits live settings, live screen message, and Connected screens only (no publish/copy buttons or version indicator); Test Admin edits the preview draft settings/message and Connected screens only. A one-shot live `ding` sound (`media/ding.wav`) can be pushed via the token-protected `POST /api/ephemeral` SSE event; it is not persisted or replayed.
- Seasonal objects are server-driven via content `objectDefinitions` (currently trees only; future sprite assets/pumpkins can be added with spawn rate/max/density/scale/lifetime rules). Sprites preload alongside trees. Scene/settings `localStorage` persistence code is retained but currently disabled (`LOCAL_PERSISTENCE_ENABLED = false` in `index.html`); only the device ID is stored.
- Page code loads on screensaver restart (no periodic `state.json` poll or version reload). Newer page code fetches `/api/settings` and `/api/content`, opens SSE `/api/events` for live settings/content/reminders/object definitions, falls back to 60s content/heartbeat sync, keeps device ID + schema marker in local storage, and renders reminders. The old static `state.json` path remains as a compatibility mirror for old loaded TV pages until a restart; `pollSeconds` is legacy-only.

## Sandbox (`public/sandbox/`)

Experimental and work-in-progress files. These may not work properly.

| Path | Description |
|------|-------------|
| `sandbox/bigpickle/index.html` | 🏰 Tower Defense game |
| `sandbox/bigpickle/bible/` | ✝️ Bible Memory Verse app (multi-file: HTML + CSS + JS) |
| `sandbox/Poop/` | Experimental pages |
| `sandbox/googleDoc.html` | Google Doc embed experiment |
| `sandbox/googlesheetfetch.html` | Google Sheets fetch experiment |
| `sandbox/sounds_test.html` | Audio/sound testing |
| `sandbox/song-canvas/` | Song Canvas prototypes 1–9, sampled instrument library, contextual taste studio, and section curve/discovery lab |
| `sandbox/message.html`, `meta.html`, `test.html`, `two.html`, `trains.html` | Misc experiments |

## Tools (`public/tools/`)

Standalone utility apps:

| Path | Tool | Description |
|------|------|-------------|
| `tools/lifeProgress.html` | Life Progress Tracker | Date-based life progress calculations |
| `tools/funtext.html` | Fun Text Generator | Text transformation / styling tool |
| `tools/multiStepCalculator.html` | Multi-Step Calculator | Financial calculator with compound interest |
| `tools/AttractionChart.html` | Attraction Chart | Chart/visualization tool |

## Existing Agent Docs

- **`public/CLAUDE.md`** — Older Claude Code guidance file (predecessor to this documentation)
- **`public/DEPLOY.md`** — Deployment instructions for the multiplayer basketball app behind nginx
