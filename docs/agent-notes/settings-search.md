# Settings: rows, icons, search

2026-12-25, "can we have a proper search in settings please", "also have icons for each?".

- **One list**: `lib/settings-index.ts` holds every setting once: id, page, group, title, line, other words, icon.
  `<Row id="look.accent">` (`components/SettingRow.tsx`) takes its title, line and icon from it (`desc` only where the
  line changes with the state); blocks that are not a Row carry `{...settingMark('phone.pair')}`. **A new setting is one
  entry there plus its row**; the types refuse an unknown id and `settings-search.test.ts` fails on an entry without a
  row, a hand-written row without a `SettingIcon`, or a group its page does not have. A row that is data (one per
  project) gives `icon` and `title` instead of an id and is not searched.
- **Only fixed words in the list**, never a live value (a login, a project, an account): the results are drawn outside
  the pages sealed from agents (`data-agent-sealed`). A result has no control; it opens the page and gives the ROW the
  focus, never its switch. The page takes no clicks for 450 ms (`data-landing`), so a double-click on a result, a
  person's or an agent's, cannot press what the page shows there.
- **Not there now**: a row drawn only in some states has `absent` (`at` the row that brings it back, `say`); the search
  lands there and says it. `only` leaves out what this Mac or build does not have (Superagent Control in a stable
  build, no lid, not a Mac).
- Files: the rules `lib/settings-search.ts`, opening a result at its row `lib/setting-landing.ts`, the list of results
  `SettingsResults.tsx`, the rows' look `setting-row.css`.
- Search rules (`settings-search.ts`): every word must fit (title, then words, group, line, page), any order, half
  words, plurals; one wrong letter only when nothing fits as typed; filler words ("how do I turn off") are ignored.
- While searching, `.settings-content` stays mounted, only hidden. The landing keeps the row in place while the page
  loads its parts and stops at the first wheel, press or key.
- Icons: 16px lines in the secondary text colour on the title's first line; the page column is 28px wider (648 / 748)
  so rows keep their exact height. Narrow Settings (640px and less): the box moves beside the title.
- Tests: `e2e/settings-search.spec.ts` opens every setting from the search, with Superagent Control off and on;
  real data `e2e/settings-search-real.spec.ts` (COVE_PERF_DATA, SETSEARCH_SHOTS, SETSEARCH_TAG=before + COVE_APP_OUT;
  heights-*.json compares row heights).

## In the quick search, ⌘K (2026-12-30, "i should be able to get to the stuff in the settings as well please")

- A "Settings" section in `CommandPalette.tsx`, from the same list and the same search (`lib/palette-settings.ts`):
  at most 6, never for one letter or a long message, above "Ask the Conductor". It stays below a chat, project or
  action that holds the query; a setting named exactly like it goes higher (`settingsSectionScore`).
- Picking one sends `cove:open-settings` with `{section, setting, find: true}`; Settings takes it once, open or not,
  and lands like its own search. It never changes a setting; the sealed pages stay sealed.
- `SECTIONS[].aka` are other names of a page itself ("analytics" is Statistics).
- Drift guard: `lib/palette-settings.test.ts` finds every entry and page by name.
