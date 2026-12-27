# Keyboard shortcuts

The whole set is `shared/shortcut-sheet.ts` (what the cheat sheet draws: ⌘/, `?`, Help → Keyboard
Shortcuts, Settings → Keyboard "Show all shortcuts", the palette) and `APP_SHORTCUTS` in
`shared/shortcuts.ts` (clash list for the rebindable sidebar key; a unit test keeps every chord
unique and off macOS's). Add a new key to both.

- ⌘ chords are menu items (`main/menu.ts`: File ⌘T, Edit ⌘F, View ⌃⌘A, **Go** ⌘⇧C / ⌥⌘↑↓ / ⌃⌥⌘↑↓ / ⌘[ ⌘] /
  ⌘⇧I / hidden ⌘1–9, **Chat** ⌘L / ⌘↓ / ⌘., Help ⌘/), so they work while a page or the simulator has
  the keyboard; they arrive through `onMenu` and are handled in `lib/app-shortcuts.ts`. A page
  handler that `preventDefault`s wins over the menu (a split keeps ⌘1–8, ⌥⌘arrows, ⌃Tab).
  `registerAccelerator: false` items (⌘[ ⌘] ⌘↓) only show the key; the page answers it.
- Bare keys never act while text is edited (`lib/keyboard.ts`): the agents list's ↑/↓ and Return only
  with the message box empty or unfocused, ⌥↑/⌥↓ even while typing, Esc never discards text and in
  the Conductor (Main or a docked agent) never stops a turn (stop is ⌘.; plain chats keep Esc-stops).
  `overlayOpen` lists what holds the keys; not `role="alertdialog"`, which is the in-chat permission card.
- The agents list (`ConductorPanel`): selection `kb-sel` in the order the list shows, scrolled into
  view; Esc / ⌘[ back keeps the agent selected; ⌘] on the list reopens the last one. A question with
  the keyboard on it shows number keys 1–9 (`keyboard.css`), Esc = Not now.
- ⌃⌘A hides the agents column app-wide (`cove.agentsHidden`, read by ChatDesk).
- e2e: `shortcuts.spec.ts`; real data `shortcuts-real.spec.ts` (COVE_PERF_DATA, KEYS_SHOTS: frame
  sequence through 30+ agents, a running agent kept running after Esc); native menu pictures
  `menu-shots.spec.ts` (COVE_E2E_QUIET=0, MENU_SHOTS; shows a window for ~30 s).
