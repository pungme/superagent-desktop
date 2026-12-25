# Apps people make in Superagent (2026-12-25, "Build apps inside Superagent")

Say what an app should do (Apps → New app…, ⌘K, or in any chat) and an agent builds it beside its conversation. Plan
`.superagent/user-apps/PLAN.md` (this is its phase 1), approved mockups `.superagent/user-apps/draft/`. An app is a row in
`user_apps` (cove.db), a folder `<userData>/apps/<id>/` and a conversation in the Chats workspace whose cwd is `files/`.

- `files/` is what the agent writes and the only thing served; `data.json` what the app keeps; `history/` versions for Undo
  (one per turn, 10 steps, never the data). `main/user-app-files.ts` has every way in; no Electron there, tested on real folders.
- **The lock** (`main/user-app-view.ts`; treat the page as a stranger's): one in-memory session per app; `sa-app://<id>/`
  answered only in that session and only for that id; CSP with no other address; every other request cancelled; a proxy that
  leads nowhere; WebRTC off the network; no permissions, windows, downloads, dialogs, devtools, navigation. Which app speaks
  is known from the view (`wc.ipc`, main frame, own address), never from what the page says. Loosen none of it without an
  independent security review. `about:blank` is not asked about by `will-navigate`: `did-navigate` brings the app back.
- The page gets `superagent.data` (get / set / remove / keys, `preload/user-app.ts`); localStorage goes to the same store.
  Main checks sizes again (`applyData`).
- At most 2 pages alive, closed after 5 min out of sight; an app that is not open costs nothing (`e2e/perf/user-apps-perf.spec.ts`,
  PERF=1 COVE_PERF_DATA; settle 100 s, start-up work reads as 5-7 % before that; PERF_BEFORE_MAIN = another build to compare).
- A save reloads the page only in a focused window (a load can bring the window forward); else on return. The first page
  is the exception: it replaces the outline at once (`outline`), through `withoutStealingFocus`.
- `app.working` is main's `isGenerating`; the window's `busy` misses a turn main started, so ChatDesk
  hands it to EasyChat (`working`) and the chat shows its working line.
- `rig()` launches with `colorScheme: null`: Playwright otherwise makes every page light, the app's too.
- Tools `apps_*` (`main/user-apps-tools.ts`). apps_create asks with a card unless the person's own latest message asked for an
  app (`shared/user-apps-ask.ts`); apps_delete always asks; both on the Auto-allow floor. `apps_check` runs on a copy of the data.
- Window: `lib/user-apps.ts` (its own small store), AppsSection, NewAppSheet, AppPane (box for the native view, a still under
  overlays), user-apps.css. In ChatDesk `uapp` = the conversation belongs to an app: the app is the desk, nothing else opens there.
- In a split window under `MINI_BELOW` the app has the window to itself (`appFills`); Change shows its chat there with the app
  as the mini. Header, mini and the Splits row show the app's own tile (`AppTile size`).
- One open app (`e2e/perf/user-apps-open-perf.spec.ts`, 2026-12-25): untouched adds 0 to a 0.6 % window; scrolling without a
  stop plus two presses a second 12 %.
- Privileged schemes can be registered once: `registerPdfScheme()` does both.
- Not built: mail and other data, network, links out, downloads, schedule, iPhone, sharing.

Tests: `main/user-app-files.test.ts`, `shared/user-apps.test.ts`, `e2e/user-apps.spec.ts` (confinement with a control that
does get out; restart, change, Undo), `e2e/user-apps-window.spec.ts`, `e2e/user-apps-split.spec.ts`, `e2e/user-apps-real.spec.ts` (pictures),
`e2e/user-apps-live.spec.ts` (CLAUDE_LIVE=1, a real agent). `shoot` in `e2e/_user-apps.ts` lays the native view over a page picture.
