# Apps people make in Superagent (2026-12-25, "Build apps inside Superagent")

Say what an app should do (Apps → New app…, ⌘K, or in any chat) and an agent builds it beside its conversation. Plan
`.superagent/user-apps/PLAN.md` (this is its phase 1), approved mockups `.superagent/user-apps/draft/`. An app is a row in
`user_apps` (cove.db), a folder `<userData>/apps/<id>/` and a conversation in the Chats workspace whose cwd is `files/`.

- `files/` is what the agent writes and the only thing served; `data.json` what the app keeps; `history/` versions for Undo
  (one per turn, 10 steps, never the data). `main/user-app-files.ts` has every way in; no Electron there, tested on real folders.
- **The lock** (`main/user-app-view.ts`; treat the page as a stranger's): one in-memory session per app; `sa-app://<id>/`
  answered only in that session and only for that id; CSP with no other address; every other request cancelled; a proxy that
  leads nowhere; no permissions, windows, downloads, dialogs, devtools, navigation. Which app speaks
  is known from the view (`wc.ipc`, main frame, own address), never from what the page says. Loosen none of it without an
  independent security review. `about:blank` is not asked about by `will-navigate`: `did-navigate` brings the app back (at once, then at most every 2 s).
- **No name look-up either** (review 2026-12-25): `<data>.somebody.com` reaches that domain's name server though nothing
  connects, and policy, request filter and proxy see none of it. Three things hold it together, none enough alone:
  1. `dns-prefetch`: `--blink-settings=dnsPrefetchingEnabled=false` for that page's process (`additionalArguments`).
  2. WebRTC (server and candidate names): deleted from every window by `main/user-app-lock.ts`, given to the engine over
     `wc.debugger` (`Page.addScriptToEvaluateOnNewDocument`). A preload is not enough: Electron runs none in a blank frame
     reached in the moment it is made. Not locked = not opened; channel lost = the page is ended. Same script: `print`,
     `execCommand` copy/cut/paste/print, `queryLocalFonts`.
  3. The page's own policy says `sandbox allow-scripts allow-forms`. Without it a frame with `sandbox` gets a process of its
     own, where 1 and 2 do not hold (`Target.setAutoAttach` does not stop a `srcdoc` one). So the page has no origin: its
     files need `access-control-allow-origin: null` and the scheme `corsEnabled` (modules, fetch), and it cannot reach
     into its own frames. It also has no IndexedDB or cookies.
  `e2e/user-apps-names.spec.ts` reads Chromium's network log, with the same page in an ordinary window as the control.
  RUN IT AFTER EVERY ELECTRON UPDATE: 1-3 lean on how the engine works today.
- What it cannot stop: a hole in Chromium itself. It is the engine's sandbox, like any web page's.
- The page gets `superagent.data` (get / set / remove / keys, `preload/user-app.ts`); localStorage goes to the same store.
  Page and main count with the same code (`shared/user-app-data.ts`), so what the page took is kept; over the limit `set`
  throws. A failed write is kept and tried again after 2, 5, 15, 30 s (`main/user-app-keep.ts`); the bar and the row say "Not saved".
- A permission card is never out of sight: the app's chat comes out while one waits and its mini hides (`chatAsks` in
  ChatDesk, `onNeedsYou` in EasyChat), the row says "Needs you". `[data-native-pane]` marks a box a native view covers.
- At most 2 pages alive, closed after 5 min out of sight; an app that is not open costs nothing (`e2e/perf/user-apps-perf.spec.ts`,
  PERF=1 COVE_PERF_DATA; settle 100 s, start-up work reads as 5-7 % before that; PERF_BEFORE_MAIN = another build to compare).
- A save reloads the page only in a focused window (a load can bring the window forward); else on return. The first page
  is the exception: it replaces the outline at once (`outline`), through `withoutStealingFocus`.
- `app.working` is main's `isGenerating`; the window's `busy` misses a turn main started, so ChatDesk
  hands it to EasyChat (`working`) and the chat shows its working line.
- `rig()` launches with `colorScheme: null`: Playwright otherwise makes every page light, the app's too.
- Tools `apps_*` (`main/user-apps-tools.ts`). apps_create asks with a card unless the person's latest message opens with an
  unmistakable request (`shared/user-apps-ask.ts`: "make me an app…", not "an app icon" or "an app store listing"), once per message, and not after reading web or mail.
  An agent's brief is marked as one (`via: 'agent'`, `briefFrom`; the chat says "From an agent").
- What an app keeps is for its own chat. From another chat of the same workspace check, undo and change ask first; a chat
  of another workspace does not find it. What a page says is prefixed as untrusted, and another chat's turn is tainted by it.
  Agents' file tools and shell are kept out of the apps folder (`shared/user-app-guard.ts`): a list of known ways, only for
  agents with the hook (Claude, Antigravity), not a sandbox.
  Say it as it is, nowhere stronger: "Superagent asks before another chat looks inside an app. An agent that can run commands
  on your Mac could still find the file, as it could any other file of yours." "The agent that builds an app can read what you
  keep in it. Be careful with text from strangers." "If an app says Not saved, free some space before you quit."
- The app's OWN agent is not made to ask more after it read its app: in real runs agents changed the app with small scripts
  (`python3 - <<E`) right after `apps_check`, which the injection check cannot judge, so ordinary changes would ask.
- Entries still unsaved when Superagent quits on a full disk are lost. A question at quit is wanted before a stable release.
- Window: `lib/user-apps.ts` (its own small store), AppsSection, NewAppSheet, AppPane (box for the native view, a still under
  overlays), user-apps.css. In ChatDesk `uapp` = the conversation belongs to an app: the app is the desk, nothing else opens there.
- In a split window under `MINI_BELOW` the app has the window to itself (`appFills`); Change shows its chat there with the app
  as the mini. Header, mini and the Splits row show the app's own tile (`AppTile size`).
- One open app (`e2e/perf/user-apps-open-perf.spec.ts`, 2026-12-25): untouched adds 0 to a 0.6 % window; scrolling without a
  stop plus two presses a second 12 %.
- Privileged schemes can be registered once: `registerPdfScheme()` does both.
- Not built: mail and other data, network, links out, downloads, schedule, iPhone, sharing.

Tests: `main/user-app-files.test.ts`, `shared/user-apps.test.ts`, `e2e/user-apps.spec.ts` (confinement with a control that
does get out; restart, change, Undo), `e2e/user-apps-names.spec.ts` (network log),
`e2e/user-apps-safety.spec.ts` (cards, saves, small powers; COVE_APP_OUT = another build), `e2e/user-apps-window.spec.ts`, `e2e/user-apps-split.spec.ts`, `e2e/user-apps-real.spec.ts` (pictures),
`e2e/user-apps-live.spec.ts` (CLAUDE_LIVE=1, a real agent). `shoot` in `e2e/_user-apps.ts` lays the native view over a page picture.

Files besides those above: `main/user-apps.ts`, `AppPane.tsx`.

## Choose the app's agent and find its chat (2026-12-28)

- NewAppSheet uses the composer's agent-menu styles and ProviderLogo, with `envDetect` readiness.
  The initial pick is the current default; `userApps.make(brief, provider)` writes only the new
  chat's provider, before opening it or sending the brief. Missing/signed-out agents say why.
- Existing apps keep EasyChat's agent/account picker and its normal session handoff. Its call to
  `setChatProvider` passes `rememberDefault: false` (the fourth positional argument), so an app
  choice leaves the default for other chats alone. It never replaces the app, data or history.
- `changeApp` reveals the existing chat, including a folded one. ChatDesk consumes the request
  once visible and focused, reveals a narrow split's chat too, then focuses the composer.
  The bar's Change always opens/focuses; Hide the chat is a separate button. The shared appMenu
  adds Change, so the sidebar gets it without an AppsSection edit.
- Integration with #703 (`make-change-own-branch-my70kl7g`): retain its draft initialization in
  NewAppSheet and its sharing menu items in lib/user-apps. Resolve `createUserApp`'s overlapping
  signature by adding optional `provider` to its first argument; write the provider inside its
  transaction immediately after `createChat`. #703 at `a6971e6b` does NOT assign Claude; add
  `if (staged?.origin === 'received' || o.provider) setChatProvider(chatId, staged?.origin === 'received' ? 'claude' : o.provider!)`.
  In `chatOf`, immediately after the replacement `createChat(...)`, add
  `if (a.origin === 'received') setChatProvider(chatId, 'claude')`.
  Preserve main-process `receivedChatScope`/`setStaysOnAgent` checks unchanged.
  EasyChat already checks `ownApp.origin === 'received'` at its agent menu and `pickProvider`,
  hiding non-Claude options and refusing a non-Claude pick when #703's origin field is present.
  Its effective provider is always Claude for a received app; legacy incorrect stored choices
  are normalized to Claude without changing the global default. This also labels the composer
  correctly before the stored choice has been repaired.
  No changes to the lock, permissions or network code are needed.
- #711 (`sidebar-top-redesign-my7ecqzo`) changes AppsSection's header/create placement. This change
  leaves that file alone; its app menu comes from lib/user-apps, so both sidebar edits can remain.
- `e2e/user-app-agent-picker.spec.ts`: Codex app-server and Claude stream-json stand-ins; builds,
  changes, provider switches, data/Undo retention, default isolation, Change focus and sheet/menu
  pictures at 1440/800 px in light/dark. `COVE_PERF_DATA` clones data_copy output;
  `APPS_SHOTS` keeps pictures. Readiness is controlled in the test; no real inference is used.

### Review fixes (review-716)

- `stopAgent` publishes `turn-cancelled` after killing the outgoing process. The companion log
  tracks the session owning the turn, clears that turn and broadcasts idle immediately, including
  when an idle replacement already exists. Cancellation cannot clear a newer session's turn.
- The sheet focuses the selected ready agent on opening, arrows skip unavailable agents and
  wrap, and Escape closes only the menu and restores focus. Make rechecks readiness before
  creating anything; failures keep the brief and attachments, with an explanation and retry.
- `e2e/user-app-agent-regressions.spec.ts` keeps Codex signed in for the reviewer's later flow,
  asserts idle and successful Undo after a running switch without another message, and covers
  normal chats and signed-out submission separately. The original reviewer edges probe remains
  unchanged: its old-bug assertion (lines 94–107) is expected to fail after the readiness fix.
- Trial integration conflicts: main/user-apps.ts, preload/index.ts, renderer/components/user-apps.css,
  renderer/lib/user-apps.ts, and this note. Retain #703's transactional staging, file/catalog/share
  API and draft state; retain this branch's optional provider, Change request and menu actions.
- #703's `user-app-share.test.ts` store mock also needs `setChatProvider` writing a `provider`
  column in its in-memory chats table. The trial adds that column and asserts received creation
  records Claude; it preserves all existing assertions. The trial-only integration patch is kept
  with the verification artifacts, not applied to #703's branch.
- The app chat’s unfolded agent menu drops its fixed minimum width so it fits narrow panes;
  the received-app integration test asserts its right edge stays inside the window at 800 px.

### For the Apps page (#703): reuse from here

- `changeApp(id)` (lib/user-apps.ts): opens the app, shows its own chat and puts the cursor in the box. It works for hidden,
  archived and deleted chats. ChatDesk.tsx consumes `useUserApps.changing`.
- `AppBar` / `AppActions` (AppPane.tsx): Change and Hide the chat. `appMenu` (lib/user-apps.ts) has Change too.
- `NewAppSheet` holds the agent picker (its readiness check runs again at "Make it"); open it with `askNewApp()`.
- `userApps.make(brief, provider?)`, `makeUserApp` and `createUserApp({ provider })`: the pick is this app's only.
- `setChatProvider(ws, chat, provider, rememberDefault = false)` (state.ts): switch one chat, keep the default.
- A phone's queue across a switch needs nothing from the page: main/phone-queue.ts.
