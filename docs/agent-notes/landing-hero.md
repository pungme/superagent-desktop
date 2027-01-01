# The landing hero (docs/index.html, the carousel at the top)

- Five slides: Software, Expenses, App building, Weekend trip, Launch day. The story of each is in `app/scripts/landing-hero-scenes.mjs`; the pages beside the chat and the pictures agents send are in `landing-hero-pages.mjs`. All names, projects and numbers are made up.
- The Mac window is the built app's own markup, played by `docs/hero-live.js`. The iPhone shows screenshots of the real iPhone app's demo mode. Below 735 px the iPhone stands alone and large: a whole Mac window is too small to read there.
- Order when something changes: `landing-hero-capture.mjs` (Mac), `landing-hero-ios.mjs` (iPhone, needs a simulator with the app), `landing-hero-stills.mjs` (side windows, no-JS pictures), `link-preview.mjs`, then `check-landing-hero.mjs`.
- Every chat starts with an earlier question and answer, so neither window nor phone opens half empty.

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
