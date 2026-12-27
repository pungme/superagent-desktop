# Favorites in the sidebar (2026-12-02, a power user: "my project & chat view gets longer & longer")

A section under Pinned, above Chats (`FavoritesSection` in Sidebar.tsx, reusing `PinnedRow` with
`sortable={false}`; `assets/favorites.css`). A chat stays in its project too. Rules in `shared/favorites.ts`,
database in `main/favorites.ts` (no Electron), wiring in `main/favorites-schedule.ts`.

- Columns on `chats`: `favorite` (0 / 1 starred by hand / 2 added by the sweep), `favoriteAt` (starred, or
  for an added one the last time the person wrote in it), `favoriteOff` (taken out by hand: never re-added
  by the sweep; starring again clears it).
- The sweep: 20 s after launch and every 30 min, adds once per calendar day (kv `favorites.lastSweepDay`)
  the chats the person wrote in since the last sweep, never today (the first ever sweep looks at
  yesterday). "Wrote in" = a `user` event with no `source` and no `[Superagent]` / `[Conductor]` prefix, in
  a chat that is not a Conductor Main or worker (they have their own section) and not incognito. Driven
  from `chats` so each chat is one primary-key range on chat_events (40 ms on an 830 MB store; a time scan
  took 1.8 s). Every run also drops added favorites not written in for `keepDays`; starred ones never go.
- **Adding by itself is OFF by default** (2026-12-21, "i swear i never use fav but somehow fav is showing up";
  on a data copy all 8 favorites were `favorite = 2`, sweep-added, none starred, setting never touched).
  `favAutoOn` is true only for `'1'`. With it off every run clears ALL added favorites (`favorite = 2`,
  `favoriteOff` untouched); stars stay. e2e `favorites-off-by-default-real.spec.ts`.
- Settings → General → Favorites: "Add the chats you work in" (`cove.favoritesAuto`, off unless '1') and "Remove added
  chats" after 3/7/14/30 days or Never (`cove.favoritesKeepDays`, default 7); a change calls
  `favorites:sweep` so it applies at once.
- Star by hand: hover star on tree rows, branch rows, Chats rows and Favorites rows (`FavStar`), and
  Add to / Remove from Favorites in the chat and project-row menus. IPC `chat:favorite`, then
  `projects:changed`. The section is sorted by `favoriteAt` (stable, not by reply), pinned chats are
  left to Pinned, first 8 then "Show all N", folds with a count (`sidebar.favoritesCollapsed`).
- Not on the phone yet: it would need `favorite` on the companion's chat rows (`listChats` in
  companion/rpc.ts), a `chat.favorite` RPC beside `chat.pin`, and a Favorites section in the iOS chat list.
- Tests: `main/favorites.test.ts`; real data `e2e/favorites-real.spec.ts` (COVE_PERF_DATA, FAV_SHOTS,
  FAV_DAYS: the clone is set as if last swept FAV_DAYS ago).
