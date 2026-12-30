# The desk's tabs, and a pane beside (2026-12-21)

"this should be like tabs where when i select it switch between them … (folder, todo, terminal and browser)",
then "or no its more like its add more to the split view?".

- **Tabs** (54e59d5a, `lib/desk-tabs.ts`, ChatDesk.tsx `pickTab` + the settle effect): Files, Todo, Terminal and
  Browser show one pane at a time. A click shows it and closes the others; a click on the one showing closes it.
  The menu, ⌘K, ⌃`, app_open_view, open_file and links switch the same way. An agent's browsing never takes the
  desk from a tab the person has open (`agentRevealAt`).
- **Beside** (ChatDesk `beside`, `pickBeside`, `tabProps`): ⌥-click a tab, or right-click → "Open beside", opens
  it NEXT to the tab on screen, in its own `.desk-card-beside`; ⌥-click again (or "Close … beside") closes it.
  A plain click never stacks: it switches to that one tab alone (picking the one beside makes it the tab).
  Closing the tab leaves the one beside as the tab. Remembered per conversation (`deskBeside:<desk>`), left out
  of the settling. Lit with an outline (`.toolbar-btn.on.beside`). Files beside = the tree on the left plus any
  file it opens. Opening one beside widens the desk to 760px when it can; a desk under 640px (Main's view
  column) puts it below the tab instead (`.desk.beside-below`).
- **The strip** (2026-12-28, "this could also be somewhere else right? redesign maybe", then "Strip on the left"):
  the tabs stand in `.desk-tabs`, 46px down the left edge under the header, right beside the pane they open (panes
  open on the left), so the header starts with the project's name. It is there with no pane open too: an icon never
  moves. One entry in `TAB_LOOK` (ChatDesk) per tab. Its width comes out of the PANE: `chatBasis` / `paneBasis` /
  `shareAt` (`lib/desk-tabs.ts`, `TAB_STRIP_W`) keep the chat as wide as without it, and the Conductor's `roomFit`
  gets the row less the strip. The agents column's room leaves the strip out too
  (`columnsRoom`): dragged wide it lay over the chat. The browser's bar packs closer under 560px (`.snug`) and keeps
  the browser switch down to 360px. No strip in a split's window (tabs in its own small header), a docked agent, an app,
  or Chats (its one Browser button leads the header). Find a tab in a test by `[data-tab="…"]`, not in the toolbar. Every icon in the strip (Contacts, Builds, own
  apps, Add apps too) is a bare glyph unless its tool shows; the faint tint is the pointer's hover (`files-sidebar-real.spec.ts`).
- **No tabs inside the pane** (2026-12-30, "redundant here as well lets get rid of the top tabbar switching"): Todo,
  Contacts and Builds are three views of one pane (`boardOpen`), switched only by their icons. ChatDesk alone knows the view
  (`boardPicked` = `boardViewOf(saved, ships)`, saved in `deskTab:<project>`) and hands it to BoardPanel, which shows its name
  as a title. `pickBoard(view)`, `pickBeside('board', view)`; a view taken out of the strip gets its icon while it shows.
  A window of a split has no strip: there the title is a small menu, and the header's one icon wears the view that shows.
  ⌘K: "Toggle todo board" is always Todo, "Show contacts". Real data: `e2e/strip-no-tabs-real.spec.ts`
  (COVE_PERF_DATA, STRIP_SHOTS; STRIP_BEFORE=1 + COVE_APP_OUT for the build before).
- **The look** (2026-12-25, "it should be clear to the user which one is currently selected"; main.css
  `.toolbar-btn[data-tab]`): only the open pane's button has a box (18% of the accent, bolder glyph); the others are
  bare glyphs, hover is a faint box. Beside = an outline and a full-strength glyph. Never give the unselected ones a
  fill again: at 5% against 7% nobody could tell. Files is lit for the tree or a file in the viewer.
  `e2e/desk-tabs-look-real.spec.ts` (COVE_PERF_DATA, LOOK_SHOTS) measures it in every state, light and dark.
- The right-click menu is the app's own (`components/ContextMenu.tsx`); `lib/local-menu.ts` `showLocalMenu`
  shows one built in the window (no main round trip).
- Tests: `lib/desk-tabs.test.ts`, `e2e/desk-tabs-real.spec.ts` (COVE_PERF_DATA), `e2e/desk-beside.spec.ts`
  (fixture; DESK_BESIDE_SHOTS=<dir> for light/dark pictures).
- **The browser pane's own tabs** (2026-12-30, "i should be able to reorder please"): drag (same feel and
  `lib/reorder.ts` as the strip), right-click → Move Tab Left / Right, ⌥← / ⌥→ on a focused tab. Order is the saved
  `browserTabs:<pane>` list; the chat's base tab can be anywhere in it. The panes render in id order, so a move never
  touches a page. Agents know a tab by a NUMBER that stays with it (`tabNumber`, main/chat-browser-tabs.ts), not by
  its place, and it is never reused, so `browser_tabs` can read 0, 2, 3. Commands to the window carry the tab id.
  The user's own browser (Brave…) has no tab row of ours. Real data: `e2e/browser-tab-reorder-real.spec.ts`
  (COVE_PERF_DATA, TAB_SHOTS).
