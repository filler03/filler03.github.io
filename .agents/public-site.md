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

- **`screensavers/christmas/`** — TV screensaver page (`index.html`, `state.json`, `media/` incl. `test-pattern.png`, `egg.svg`, `ding.wav`). It currently runs the **pixel-art pets variant**: a pixel-art meadow with 12 dog breeds (idle, walk, sniff, bark, zoom), 8 cat breeds (sit, walk, groom, meow, pounce), and 3 bigger background big cats — lion, tiger, and white tiger (walk, roar, run, lie) — rendered from 2× resolution sprite sheets under `media/dog-*.png`, `media/cat-*.png`, and `media/bigcat-*.png`; up to 7 dogs, 4 cats, and 3 big cats, with arrivals/leavings when crowded. Big cats spawn at a further-back depth (above the foreground dog/cat ground range) and are visually larger than the foreground pets. The admin `headline`/`subtext` screen-message fields and the page's decorative-letter overlay engine remain available, but no default celebration message is currently displayed. Left/Right pans the camera (`0` speed is still), Up/Down adjusts pet visual scale. Earlier variants remain in git history: chicken at `dbec60c` and winter tree at `a83a006`. Sky, sun/moon position, star visibility, and landscape brightness still follow local time of day.
- **Preview:** `screensavers/christmas-preview/` is the test copy of the pixel-art pets variant with a preview badge, preview APIs/SSE (`/screensaver-admin/api/preview/*`), and separate preview storage/device keys. It currently shows **only new smooth animals**: all 8 **Vinish dogs** (golden retriever, German shepherd, Siberian husky, dalmatian, beagle, corgi, dachshund, pug; `media/dog-vinish-*.png`, 4224×1632, 12×6 cells of 352×272, ground line y=260; animations idle/walk/trot/run/sit/bark) with one of each seeded, limit 8–10, ~60ms clip crossfades and eased velocity; and 3–4 **Vinish tiger / white tiger** big cats (`media/bigcat-vinish-tiger.png`, `bigcat-vinish-white-tiger.png`; 432×192 cells). Both packs are by vinish.dev, CC BY 4.0, with visible preview credit and `media/CREDITS-vinish-dogs.txt` / `CREDITS-vinish-big-cats.txt`; cats are disabled and no old pixel dog/cat/lion assets are loaded or drawn. Live still uses the original pixel pets. See [`.agents/screensaver-admin.md`](screensaver-admin.md) for details and the revert path. Preview admin edits and preview page connections do not touch live state; publishing to live is done only by the assistant on owner request via the admin API.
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
