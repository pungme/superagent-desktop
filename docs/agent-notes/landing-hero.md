# The landing hero (docs/index.html, the carousel at the top)

- Five slides: Software, Expenses, App building, Weekend trip, Launch day. The story of each is in `app/scripts/landing-hero-scenes.mjs`; the pages beside the chat and the pictures agents send are in `landing-hero-pages.mjs`. All names, projects and numbers are made up.
- The Mac window is the built app's own markup, played by `docs/hero-live.js`. The iPhone shows screenshots of the real iPhone app's demo mode.
- Below 735 px the Mac window is still the main thing ("Why are we only showing mobile app when open in mobile", 2027-01-01), never the iPhone alone. A whole window is too small to read there, so the same window stands large and the view glides to what each step is about: `SHOTS` in `docs/hero-live.js`, `[left, top, width, ms]` in the app's own px. Every example opens at the window's corner, and the bottom right corner belongs to the small iPhone. After a change to a story, look at every view at 360 and 390 px.
- Order when something changes: `landing-hero-capture.mjs` (Mac), `landing-hero-ios.mjs` (iPhone, needs a simulator with the app), `landing-hero-stills.mjs` (side windows, no-JS pictures), `link-preview.mjs`, then `check-landing-hero.mjs`.
- Every chat starts with an earlier question and answer, so neither window nor phone opens half empty.

## The files

- `docs/hero-live.js`: plays the hero, written by hand. The carousel, the steps of each story, the iPhone's screens, and the page beside the chat.
- `docs/hero-app.js`: the app's own markup and styles for the first slide. Made by `landing-hero-capture.mjs`; do not edit by hand.
- `docs/hero-more.js`: the same for the other four slides, fetched after the first one plays. Made by the same script; do not edit by hand.
- `scripts/landing-hero-*.mjs` (in `app/`): retake the hero: the stories, the Mac window, the iPhone screens, the side windows.
- `scripts/check-landing-hero.mjs` (in `app/`): plays the whole loop headless at several widths, light and dark, and fails on overlaps, sideways scroll or console errors. Run from `app/`: `node scripts/check-landing-hero.mjs <folder for pictures> ../docs`.

**Not on main yet (2027-01-01).** The published page was made with newer scripts than main has. They are on the branch `landing-hero-carousel` (`daa72f89`): newer versions of `check-landing-hero.mjs`, `landing-hero-app.mjs`, `-capture`, `-ios`, `-scenes`, `-stills` and `link-preview.mjs`, and two that main does not have at all, `landing-hero-pages.mjs` and `landing-hero-pictures.mjs`. The check that knows the phone layout above is on `landing-hero-scripts`, which starts from that branch. Main's older ones make the previous hero, so take the branch's before you retake or check this one. The pictures of the agents section are made by `app/scripts/landing-apps/pictures.ts`, only on the branch `landing-agent-for-that` (`840e5398`).

## Photos

All six are from Unsplash, "Free to use under the Unsplash License" on each photo's own page (read 2026-12-31): free for commercial use, no credit needed. We serve our own small copies. The hotels are invented: the photos show other places.

| File in `docs/shots` | Used for | Source |
| --- | --- | --- |
| `hero-photo-amselhof.webp` | Hotel Amselhof (a courtyard in Vienna) | https://unsplash.com/photos/a-narrow-alley-way-with-potted-plants-on-either-side-UszZioqdwqA |
| `hero-photo-ringpalais.webp` | Ringpalais | https://unsplash.com/photos/beige-concrete-building-iVmUXothgGY |
| `hero-photo-lindgruen.webp` | Pension Lindgrün | https://unsplash.com/photos/bedside-lamps-in-cozy-bedroom-NvB0xgIZcgc |
| `hero-photo-morgenrot.webp` | Haus Morgenrot | https://unsplash.com/photos/bed-with-floral-headboard-and-lamps-EBvStPI8-aE |
| `hero-photo-plane.webp` | The email in Launch day | https://unsplash.com/photos/a-view-of-the-wing-of-an-airplane-at-sunset-bcGNFkRU7nA |
| `hero-photo-door.webp` | The parcel in App building | https://unsplash.com/photos/a-cardboard-box-sitting-in-front-of-a-door-MuocECxCLlY |
