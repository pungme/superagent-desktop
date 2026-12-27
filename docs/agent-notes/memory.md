# Memory: browser pages sleep, old projects are let go (2026-12-16)

"why are we using a lot of ram?" (Activity Monitor: renderers 2.5 + 2.2 GB, GPU 985 MB). On the person's Mac after
9 h: 27 renderer processes, 6.5 GB; the main window ~1.7-2.4 GB. Measured with `e2e/perf/memory-perf.spec.ts`
(PERF=1, COVE_PERF_DATA; 17 agents streaming real sessions, all 8 Conductors visited, agents opened one after another
for MEM_MINUTES (30); every minute the window's RSS, V8 heap after GC, DOM nodes, listeners, renderer count; at start
and end a heap snapshot summed by constructor and by string kind, and Chromium's memory-infra breakdown;
MEM_SNAPSHOT_DIR keeps the raw snapshots, `scripts/heap-retainers.py <snap> [min] [prefix]` names who holds big
strings; MEM_OUT keeps memory.json and revisit timings). RSS is noisy on a Mac under
memory pressure (pages are compressed); compare the V8 heap and the memory-infra numbers.

- **Browser pages sleep** (`shared/pane-sleep.ts` the rule, `sleepIdlePanes` / `sleepPane` / `wakePane` in
  main/browser.ts). Every page an agent ever opened kept a whole renderer (70-370 MB) until its chat was deleted (3
  at 09:53, 26 at 19:00). A page hidden and unused for `PANE_IDLE_MS` (15 min; `COVE_E2E_PANE_IDLE_MS` in tests) is
  closed, checked every minute; never one on screen, parked for a picture / the phone (`compositing`), playing
  sound, shown big, or a routine's. Its address and back/forward (URL + title only: a restore with pageState failed
  with ERR_FAILED) are kept; anything that reaches for it wakes it there: `getPaneWebContents` (every agent tool, the
  phone), `browser:create` (answers the kept address so the window does not load its own over it),
  `browser:set-bounds`. A restore that fails loads the address plainly; no error page while restoring. Deleting the
  chat / project forgets a sleeping page. memory.log shows `pages=N asleep=M`. Found on the way: an error page that
  itself failed to load got an error page of its own, recursively, until main threw "Invalid string length" and
  quit; a failed `data:` load is now left alone. e2e `pane-sleep.spec.ts` (4 renderers -> 1, back on b/2, Back to
  b/1, a deleted chat's page stays gone).
- **Old hidden projects are let go** (`shared/mount-keep.ts`, the interval in App.tsx, `forgetWarm` in
  lib/prewarm.ts). Every project opened or pre-warmed stayed mounted for the window's life (visiting 8 Conductors:
  610 -> 1,093 MB, heap unchanged). Kept: the project on screen, any in the split, any with a busy chat (busyKey),
  the 3 most recently shown, anything shown in the last 10 min; the rest unmount (EasyChat hands a running turn to
  main; drafts are in main) and mount again on the next visit from the tail first (433 ms for an 18-agent
  Conductor on the real stores); a let-go project is warmed again on hover.
- **Reply pictures are read at 640 px** (`INLINE_IMAGE_WIDTH` in Markdown.tsx; they are drawn at most 280x180): at
  1600 each held ~300 KB of base64 and a ~6 MB decoded bitmap per mounted chat. The lightbox reads a file picture
  again at full size when opened (ChatImages `fetchAt` on the opened one).
- **Pasted pictures stay in transcripts** as data: URLs (1-4 MB each); a mounted Conductor Main with many pasted
  screenshots holds ~30-100 MB of them. Letting old projects go is what frees them today. Careful reading a
  snapshot: V8 cuts string names to 1024 chars and screenshots share a long PNG header, so group pictures by
  self_size, not by text (a first count said "96 pictures as 344 copies"; they were 333 different pictures).
- **Pictures of a revisit: set the theme in Settings, never by flipping `data-theme`.** The sidebar is see-through
  to the Mac's vibrancy, and `setTheme` also changes the native appearance; flipping the attribute by hand left them
  behind and drew white cards with invisible names (dark) and a black block over Default/Today/Routines (light). That
  was memory-perf's first pictures, not the unloading. `e2e/revisit-theme-real.spec.ts` (COVE_PERF_DATA, REVISIT_SHOTS)
  picks Light/Dark in Settings, lets projects go fast (localStorage `cove.mountKeepMs` / `cove.mountKeepRecent`, read
  by App.tsx), waits until hosts drop, revisits two projects, asserts Today / Routines / Recents / Conductor, every
  card's name and its contrast, and shoots on a stand-in backdrop (`html.shot-bg`); it also saves a control picture
  taken the old way, before anything was let go, which shows the same artefacts.
