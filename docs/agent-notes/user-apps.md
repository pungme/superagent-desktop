# Apps people make in Superagent (2026-12-25, "Build apps inside Superagent")

**Words (2026-12-31, the person: "Apps -> Agents", "its agent store", "wording, app > agent everywhere").** Everything a
person can read or hear calls these agents. For the ones that join later (Inbox, Ship check, invoices, Meetings) and the
iPhone, the same words:

| What it is | Say | Not |
| --- | --- | --- |
| The page, its sidebar row | Agents | Apps |
| The ready ones | the agent store; Get, Open | app store, install |
| The person's own | Your agents, your agent, an agent of your own | your apps |
| Making one | Create an agent, Create your own | make an app |
| One without a name yet | New agent | New app |
| What it shows | its page ("This page is full", "on its page") | the app, in the app |
| Changing or taking it away | Change, Remove from Your agents, Move to Trash…, "That agent is gone." | delete app |
| One somebody sent | an agent somebody sent you | a received app |
| Its chat's limit | Only this agent | Only this app |
| Files, Todo, Terminal, Browser... | tools | apps |
| The Conductor's workers, where both can be seen | Conductor agents (quick search, the head of the Conductor's list) | plain "Agents" as a heading |
| Claude, Codex, Gemini | Settings → Agents; "What it runs on" when picking one | |

"App" stays for what is one: Superagent itself, the iPhone app, Mac and iOS apps (computer use, simulator, dictation),
an app a project builds. Everything inside keeps "app" too: tool names (`apps_*`), ids, `cove.*` keys, file names, tables,
the `.superagent-app` ending, the briefings an app's own agent reads (they say once to call it "agent" to the person), and
these notes. "apps" still finds the page in quick search, as high as when it was its name (`was` in CommandPalette).
- An `agent.own.job` that has shipped is never reworded for this: another wording switches people's schedules off
  (`OWN_JOB_CHANGED`).
- The error a page gets, "This app is full", stays: pages people have look for those words. Ours show "This page is full".
- Asking for "an app" makes one, as before; "make me an agent" makes one after a card (`shared/user-apps-ask.ts` is a
  permission, so it was not widened).
- `e2e/agents-words.spec.ts` checks the page, the row and quick search, on made-up and real data.

Say what an app should do (Apps → Create an app, ⌘K, or in any chat) and an agent builds it beside its conversation. Plan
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
- Window: `lib/user-apps.ts` (its own small store), AppsRow (the sidebar's one row), AppsPage, AppName, NewAppSheet, AppPane (box for the native view, a still under
  overlays), user-apps.css. In ChatDesk `uapp` = the conversation belongs to an app: the app is the desk, nothing else opens there.
- In a split window under `MINI_BELOW` the app has the window to itself (`appFills`); Change shows its chat there with the app
  as the mini. Header, mini and the Splits row show the app's own tile (`AppTile size`).
- One open app (`e2e/perf/user-apps-open-perf.spec.ts`, 2026-12-25): untouched adds 0 to a 0.6 % window; scrolling without a
  stop plus two presses a second 12 %.
- Privileged schemes can be registered once: `registerPdfScheme()` does both.
- The Agents page (`AppsPage.tsx`): ours are `main/catalog/*.html`, built in as text (`user-app-catalog.ts`); a new version
  replaces only an unedited copy (`sourceHash`). Their preview pictures are renders of the pages with example entries.
  Builds is not an app: Hide/Show is a flag in the window (`shared/app-catalog.ts`). Agent tool: `apps_get`.
- Send to one person (`shared/user-app-package.ts`, `main/user-app-share.ts`): `.superagent-app` is JSON, checked all or
  nothing, only page files (no `.md`, dot-files or agent instruction names). Nothing is written before Add. `origin:
  'received'` stays through copies, and its chats are listed for good (`received_chats`).
- **A stranger's app, its agent** (review 2026-12-28): ask mode is not enough (the person's allow rules, Auto-allow,
  routines, Antigravity's free reads all get round it). `startAgent` sets `confined` (`receivedChatScope`): Claude only,
  `claude --restricted`, file tools Read/Edit/Write/Glob/Grep in the app's folder, no MCP, no settings. A copy of the chat
  or a chat whose app is gone gets no tool. Never give such a chat a tool or another agent without a new review. No agent tool sends or opens a file: data leaving, and a stranger's code coming in, are the person's.
  The private-data search is a list of patterns: it warns, it proves nothing.
- **After the second review (2026-12-28, FAIL on 8d0c8dff)**:
  - One rule for who may read a received app: `strangersAppRefusal` in `main/user-app-guard.ts` (only its own confined chat,
    no approval can change it). Every tool that returns something from an app calls it BEFORE asking or drawing. Tools that take a
    path or address go through `strangersFileRefusal` (`TAKES_A_PATH` in mcp.ts). A new tool of either kind must be added there.
  - Provenance that cannot be read = `'chat'` (no tools), never an ordinary agent. A test's store needs an empty usable db, not `{}`.
  - Export reads only through `readSourceFile` (`user-app-files.ts`): no-follow on the whole path, folder chain compared before
    and after, hard links refused, size counted on the bytes read. Off macOS the open follows parent folders and the compare catches it.
  - An import is unpacked in `apps/.incoming-*`, checked, renamed into place, then chat, row and origin in one transaction. The
    token is used up only by a success. Leftovers are swept at launch.
  - The send sheet says that what is written into the files goes out; keep that said, the search cannot promise more.
  - `main/claude/confined-live.test.ts` checks the limits with a REAL Claude and the sign-in this Mac has, on made-up files
    (CONFINED_LIVE=1, CONFINED_REPORT). It spends allowance and needs the person's go; without it only the checker is tested.
    Run once, 2026-12-28, CLI 2.1.358, Haiku: every outside read, search and new file refused, also through links, by @-mention
    and after resume; bypassPermissions refused. Not shown: the boundary on Edit (it stopped at "not read yet" first).
    That run ended red: the check did not know the CLI's seven built-in plugins. The check was changed after it (they are allowed;
    an Edit and a Write that need no read, and an AGENTS.md, were added) and has NOT been run with a real Claude since.
- **No page may end Superagent** (2026-12-28): in Electron 39 a `<datalist>` in a window not on screen (hidden, minimised, the
  unseen one of `apps_check`) is a SIGSEGV of the whole app, no press needed; fixed in later Electrons. `disown`
  (`user-app-lock.ts`) takes the owner window from the page, so no native suggestions at all: call it after EVERY attach,
  in the same step (`addChildView` names the owner again). It uses Electron's internal `_setOwnerWindow` and throws when that did
  not take: run `e2e/user-apps-crash.spec.ts` after every Electron update. Electron's file window needs the owner, so file inputs
  go through `user-app-pick.ts`. Pages in the browser pane are not covered.
- Not built: mail and other data, network, links out, downloads, a schedule for made apps, publishing to others.

Tests: `main/user-app-files.test.ts`, `shared/user-apps.test.ts`, `e2e/user-apps.spec.ts` (confinement with a control that
does get out; restart, change, Undo), `e2e/user-apps-names.spec.ts` (network log),
`e2e/user-apps-safety.spec.ts` (cards, saves, small powers; COVE_APP_OUT = another build), `e2e/user-apps-window.spec.ts`, `e2e/user-apps-split.spec.ts`, `e2e/user-apps-real.spec.ts` (pictures),
`e2e/user-apps-live.spec.ts` (CLAUDE_LIVE=1, a real agent). `shoot` in `e2e/_user-apps.ts` lays the native view over a page picture.

Also `shared/user-app-package.test.ts`, `main/user-app-export.test.ts`, `main/user-app-share.test.ts`, `main/user-app-guard.test.ts`.

Files besides those above: `main/user-apps.ts`, `AppPane.tsx`, `AppShareSheets.tsx`.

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
  adds Change, so the Agents page gets it too.
- A received app's chat is always Claude: `createUserApp` and `chatOf` store it, `startAgent` enforces it whatever is
  stored, EasyChat's agent menu offers nothing else (nor Apple's models). Its settings line reads "Only this app"
  (`confined` in lib/chat-settings.ts and ChatSettings), never the person's own mode; nothing there can be chosen.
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
- The app chat’s unfolded agent menu drops its fixed minimum width so it fits narrow panes;
  the received-app integration test asserts its right edge stays inside the window at 800 px.

## One Apps row, the page, and the chat beside an app (2026-12-28)

"lets have apps and when click, it open app store page, there user can add their own app or create their own. inside
their own app they can prompt and change things like with normal superagent stuff".

- `AppsRow` stands in the sidebar's top nav (sidebar-top.css): under Today and Routines, beside them from 380px of
  room. No apps in the sidebar. The row says "N needs you" / "Not saved" / a spinner for any of them, and is lit on the
  page and while an app is open. `cove.overlay` brings the page back after a restart.
- `AppsPage`: own apps first (one click opens; ··· and right-click = `appMenu`), then the ready ones not yet added;
  "Create an app" (`askNewApp`) and "Add from a file…" in the bar. One search box over both; Return opens the first match
  or, with none, starts a new app from the words. ⌘K lists the apps too.
- An app opens with its chat beside it, an added or received one as well; Hide the chat folds it (`appSolo:<id>`).
  Below `APP_SIDE_MIN` (780px of desk) the chat stands under the app (ChatDesk `appNarrow`, share in `splitv:apps`).
- A changed app refreshes when its window is in front; a quiet test sends `browser-window-focus` itself.
- Specs reach an app with `openFromPage` / `onAppsPage` (`e2e/_user-apps.ts`). `e2e/apps-look.spec.ts` (COVE_PERF_DATA,
  APPS_SHOTS): 0 / 3 / 18 apps, create, change by chat, 800px, sidebar 200 / 220 / 324 / 460, light and dark.
- Reuse: `changeApp(id)`, `AppBar` / `AppActions`, `appMenu`, `userApps.make(brief, provider?)`,
  `setChatProvider(ws, chat, provider, rememberDefault = false)`.

## After the review of b580a5a3 (2026-12-28)

- **The phone and a received app.** The phone sends its mode with every message; `sendToChatOnce` (`companion/rpc.ts`)
  compares only what such an app would really start on (never the mode, never Apple's model or an empty one), or each
  message stops the change before it. The chat is named Claude's before its first start. `chat.setAgent` refuses another
  agent and stops nothing. Tests `main/received-app-phone.test.ts`, `e2e/user-app-phone.spec.ts` (relay repo).
- **"Not saved" and "needs you" stand side by side** in the Apps row: neither hides the other.
- **A file that cannot be read is always said** (`readPackage`, `openAppFile`): a name that is not text is a damaged file.
- **Agent changed mid-request** (any chat, `pickByHand` in EasyChat): "Not finished: you switched to Codex." and "Send it
  again", once and only on a press (`lib/stopped-by-switch.ts`); a new turn takes the offer away. No button for a
  turn this window did not see begin (`joinedTurn`, `withSend`): it would send only the part added here. Nothing is offered for what
  main or a restart still hands to the next run. A switch from the phone does not say it yet.
  `e2e/user-app-review-703.spec.ts` (COVE_PERF_DATA, APPS_SHOTS).

## Apps in the project strip (2026-12-29)

Files, Todo, Terminal, Browser, Contacts and Builds are built-in apps. AppsPage groups them below the
person's own apps. Add/Remove controls membership in both Your apps and the project icon strip;
Remove never calls userApps.delete or removes any content. A removed own app waits under Ready to add.
Move to Trash remains a separate explicit action in the app menu. Builds still appears in the strip
only for projects that ship builds.

- `shared/strip-apps.ts` defines membership and built-in descriptions. `cove.stripApps.v1` is mirrored
  to the existing durable kv store. Main resolves migration through `strip-apps:startup`, independently
  of the renderer settings mirror. An existing database schema is captured before initialization;
  fresh stores get zero tools and existing stores retain the tools
  (including the old Builds-hidden preference). A failed startup read saves nothing; saved empty lists
  remain empty. Existing/new own apps are included unless removed. `orderedApps` supplies the same
  personal-apps-first, then canonical tools order to both surfaces, including after remove/re-add.
- `lib/strip-apps.ts` shares changes with the page, desks and other windows. Removing an open app closes
  its drawing; terminal sessions, browser tabs, files, todos and app data remain in their existing owners.
- The person orders the strip themselves (2026-12-30, "i should be able to reorder the app"):
  `order?: string[]` in `cove.stripApps.v1`, absent until something moves (old lists and untouched
  ones look as before). `fullOrder` gives every app and tool a place; ids are never pruned, so a
  removed app, a hidden Builds or another workspace's app keeps its place. A new own app goes after
  the last own app. `moveApp` moves among the icons on screen only. `components/StripReorder.tsx`
  (dnd-kit): 5 px before a press is a drag, ⌥↑/⌥↓ on a focused icon; Move up / Move down are in the
  icon's menu. The Conductor's ⌥↑/↓ skip `.desk-tabs`. The Agents page keeps its two groups (own apps,
  tools), each in this order. A split window's header buttons stay fixed.
  Test: `e2e/strip-reorder-real.spec.ts` (COVE_PERF_DATA, STRIP_SHOTS).
- ChatDesk shows one Add apps button at zero, and scrolls the strip when it does not fit. Existing menu,
  file, browser and agent reveal paths are independent of membership. Temporary tools offer Keep in
  the bar. Contacts/Builds keep their project BoardPanel views. An own app uses the existing AppPane
  beside the project chat; Change opens its own conversation, as does a pending guardrail ask.
- No changes to user-app-view.ts, user-app-guard.ts or user-app-lock.ts. No new app powers. The startup IPC reads/writes only navigation membership.
- Phone unchanged: its existing project views remain; Mac membership and the own-app strip are not
  mirrored to iOS. This is not a version change or release.

Checks: `shared/strip-apps.test.ts`, existing `lib/desk-tabs.test.ts`, typecheck, production build,
`e2e/strip-apps-real.spec.ts` with COVE_PERF_DATA from data_copy and STRIP_SHOTS pointing to
`.superagent/strip-apps`. The test clones both stores, uses a scratch HOME and stand-in agents, and
checks fresh/upgrade/restart, Add/Remove, temporary Files/Browser/Terminal/Contacts, own app data across
removal and restart, and 0/4/12 apps in light/dark at wide/narrow widths, plus actual scrolling with 20 apps. Screenshots include an own
native app next to the real project chat. No live stores or real agent runs are used.

## The ready-made apps are for work, and their agent fills them (2026-12-29)

The person: "make it more like ai related app maybe and more work oriented". Offered now: Meetings,
Follow-ups, Weekly report, Research, Bills (`shared/app-catalog.ts`, pages in `main/catalog/`).

- An app page cannot ask the agent for anything and the agent cannot write the person's entries. So the
  app's own agent has `apps_hand_in` (`user-apps-tools.ts`, only in the chat of one of these apps). Main
  first tries the entries on a copy (`trial` in the page: what it would leave out, and why), then adds
  them to a queue, `from-agent.json` in the app's folder (`user-app-hand.ts`: written whole, one entry per
  hand-in). A hand-in leaves the queue only when its id is in `taken`, which the page keeps together with
  the entries. Nothing is written over, and `apps_check` (opened with `?check`) takes nothing in.
- A change beside index.html no longer reloads a page that says it saw to it: main dispatches `sa-files`
  in the page, with one bit: does the app have the keyboard, or the chat (`user-app-tell.ts`,
  `hasKeyboard` in `keyboard-owner.ts`). It says so again when the keyboard leaves. A focused field in the
  page means nothing by itself: it stays focused while the person types in the chat.
- Only the very text being typed (`hold` in the page names that one field: the letter's draft, a part of this
  week's report) is put `aside`, kept with the entries, until the person stops for two minutes, leaves the
  field or goes to the chat. The entry's other fields come in at once, or an old day would land on a newer one.
  A draft that waits for a letter then marked Sent is dropped (`dropHeld`; Undo of Sent brings it back).
  Before the day turns the page, half-written text is kept (`keepHalf`).
  By hand, with real input events and the keyboard moving between app and chat: `e2e/catalog-clicks.spec.ts`
  (`CLICK_SHOTS`). Examples in our pages must not look private (`app-catalog.test.ts`), or sending one is held back.
  Undo brings the person's own text back. It takes back one hand-in at a time, newest first (`came`). `again` keeps the
  cursor and half-written text; an edit sheet saves only the fields the person changed.
- `LISTS` in each page says what may be set and what is needed; what cannot be shown is left out and
  counted. No new power for the page, no change to the lock. `fill` in the catalog is what the agent is told.
- Nothing runs by itself unless the person switched it on (next section): the words say "ask your agent" (`app-catalog.test.ts`).
- `readDay` never cuts a name: Sam, Dom, Mar, Sun, Joe Friday. Unsure means: read the day, keep the words.
  A bill's currency is the one written or the one used last, never a guess (`curName`).
- `apps_check` gives 20,000 characters at a time and says when there is more (`from`).
- `const AGENT = true` becomes false in a copy that is sent or shared: no "say in the chat" there.
- The queue is not part of a version: no Undo step, and Undo leaves it alone.
- `shared.css` and `shared.js` are written into each page when it is added: one file, like any app.
- `sourceHash` of ours covers index.html only, so agent work never counts as "the person changed the page".
- The first five (Freezer, Reading list, Workout log, Birthdays, Habits) are `retired`: not offered,
  never updated, never replaced. A redesign of them is in commit 0f0d8749, unused.
- `e2e/catalog-pages.spec.ts` (the pages alone; PAGES=<folder> for others) and `e2e/catalog-apps.spec.ts` (the real
  app and the real tool) check this without a click; example entries for pictures are in `e2e/_catalog-data.cjs`.

## Apps are agents: "There's an agent for that" (2026-12-30)

The person: "Apps should be more agent like. Theres an agent for that etc". The sidebar row is still "Apps"; renaming it is their pick.

- Words: `AppAgent` in `shared/app-catalog.ts`: `does` (three jobs), `first` (the button that puts it to work), `next`, and
  `own` (a job it may do by itself). A button never sends: the job is put into the app's empty chat box
  (`cove:insert-reference`, `ifEmpty`) and the person presses Send. Sixth agent: Release notes, for builders.
- **The strip above an app** (`AppAgent.tsx`): now / needs / last / stopped / ready, all from main
  (`user-app-agent.ts`: `isGenerating`, `waitsOnPerson`, the chat's tail). Never write a state the chat does not back.
  It is Superagent's own HTML above the native view; the page itself knows nothing of it.
- **By itself** (`user-app-own.ts`, `shared/app-schedule.ts`): a row in `routines` with `appId` and `schedule`
  ("fri 15:00", "weekdays 08:30", "daily 08:00"), off until "Switch it on". A run is a `[Superagent]` message into the app's
  own chat, with that chat's agent, account and mode: no new power. Only for ours, never a made or received app. Busy: tried again in 15 minutes; waiting on the person: in an hour. A missed time is caught up once, only
  while Superagent is open. **It is the person's alone** (review 2026-12-30, M1): the words that run are the catalog's `own.job`, which
  the sheet shows; the row keeps what was switched on, and a row with other words goes off and says so (`settleOwnJobs`), also
  after an update that words the job anew. `updateRoutine` refuses a row with `appId` (tools, Routines page, phone); `app_routine`
  only pauses it; the sheet and every switch / Run of such a row carry `data-agent-off`. Keep all of that for a new way in
  (`main/user-app-own-hands.test.ts`). Not covered: an agent's shell writing cove.db, as for everything kept there. Off from the strip, the Routines page, or by removing or deleting the app.
- **A quit in the middle of its job** (`startedJobs`, `unreadJob`, `user-app-own-quit.test.ts`): the app's chat says whether it
  started: the message is in its log in the same breath as the agent is told. Started: its time moves on at once on the next
  start, nothing sends it again, and the same run waits for what the chat says (restart-resume.ts sends the chat on; when the
  agent had shown no sign of the job yet, the job goes along in that message). Not in the log: still due, it runs once.
  Two rare double runs are left: the app's chat emptied during the run and then a quit (the proof went with it), or the Mac's clock set back to before the job's time.
- `routines.ts` gets the runner through `setAppJob` in user-app-own.ts: `user-apps.ts` must not import `routines.ts`
  (it pulls in mcp and agent).
- Tests: `shared/app-schedule.test.ts`, `main/user-app-own.test.ts`, `e2e/agent-apps.spec.ts`; pictures
  `e2e/agent-apps-pictures.spec.ts` (AGENT_SHOTS; COVE_APP_OUT = the build before).

## Apps that use this Mac (2026-12-30, "make it possible to build any kind of app that needs connection to your computer")

An app the person's own agent made may bring small helpers (`helpers` in its `app.json`); the page calls one with
`superagent.mac.run(name, inputs)` and gets text or JSON. Two kinds: **fenced** (a script that only reads the one folder
the person picked, allowed once) and **full** (one command, shown exactly, asked for every time, no Always).

- The way of a call is the comment at the top of `main/user-app-mac.ts`. Rules and words `shared/user-app-mac.ts`, the
  fence `main/app-fence.ts` (sandbox-exec profile, deny by default), running and ending `main/app-mac-run.ts`, what was allowed
  `main/app-mac-store.ts`, everything the person sees `components/AppMac.tsx`.
- **What was allowed lives only in `<userData>/apps-allowed.vault`**, sealed, with a count in the Keychain so an older copy
  allows nothing. Never in cove.db, the app's folder, its data or its history. One fingerprint covers the whole request
  and every fenced script: any change is a new question.
- Only origin `made`. `received` and `ours` get nothing and ask nothing. Never open the call to a phone or an agent's tool.
- **A command runs from a private copy** (`main/app-mac-copy.ts`, security review 2026-12-30). When the question opens, the app's
  files go into `<userData>/apps-running/<random>` (0700, 300 files and 5 MB, no links); the card's text and the fingerprints
  come from that copy, the command runs in it, and it is deleted when nobody of its group is left. So an edit while the
  question is open, right after the yes or while the script runs changes nothing. Never run from the app's own folder, and never
  read the card's text from it. Shown whole: files the command names, and app files a shown file speaks of; the rest is named.
  Everything outside is walked name by name without following links (`outsideOf`): only what root alone may write, with every
  folder and link on the way, is the system's and goes unsaid. The rest is named as "can still change after your yes", with where
  a link leads, and compared after the yes (links, folders, file; also what was not there). An installed program found by its plain name (npm, brew's
  links) is one calm line (`installed`). Refused without a question: a script outside, as the program or for a shell or interpreter
  (`runsCode`; also a file it would only read: the script must name that itself), `..`, `/.vol`, and app files that hold the app's id, so
  its real folder. Names in the copy are matched by inode, as the disk does. `sameCopy` leaves nothing out.
- **A command cannot open the apps' real folders** (`aroundFull` in `main/app-fence.ts`): everything else is allowed, but `<userData>/apps`
  is shut for it and what it starts, and the folders above cannot be renamed. So a path built of pieces reaches nothing. Price: `sudo`,
  `at` and `crontab` do not start in it (`ps` and `top` go without a fence), and a program with a sandbox of its own needs
  its option to go without. It does not bind another app the command asks (`open`, an Apple event to Terminal, launchd), so the card
  always says that files outside the copy can still change. `carriesCode` refuses words that are code (env -S, awk, git -c, ssh -o,
  find -exec …), also after the blanks are filled; that list is never complete and nothing rests on it.
- **Taking back raises the Keychain count first**, then writes the file; either is enough, both are retried every 5 s
  (`writeOwed`). When neither worked the person is told it is off only until Superagent quits (`MacState.unsaved`).
- An app is always `The app “X”` in a question, never bare, and `reservedName` (shared/user-apps.ts) refuses names like
  Superagent, Apple, Claude, look-alike letters too.
- The yes waits 0.6 s after every press, and for a command until its end was on the screen. Commands and paths are drawn with
  `bidi-override`, so the order shown is the order run.
- A question needs a real press in the page (`input-event`, 5 s) or "Connect…" above the app. Script clicks do not count;
  one press opens one question, and none from before a Disconnect or a page load.
- No fence, no run: `fenceHolds()` tries it once per start. After a macOS update run `main/app-fence.test.ts`; if it fails,
  fenced helpers must not ship. New ways out go into that test first.
- An app that asks, or ever was connected, gets `APP_CSP_STRICT` (no script in the page's text), and its own agent's turn counts
  as having read a stranger's text after `apps_check` (`readsTheMac`). `apps_check` never runs a helper: it gives the `example`.
- Known limits: a command can ask another app or launchd to run something from the app's real folder, the fence does not bind those (the
  card says it only in general: "can still change after your yes"; accepted for a first version, as the script that asks is on the card);
  a text can still pass for a program (`kindOf` in `main/app-mac-copy.ts` takes the four magic letters, a line break and a zero for one, and a shell
  reads the rest out; it is named on the card and compared until the yes; the fix is to check that a known kind of processor follows); a hard link in the folder is a file of the folder; free disk space and load are visible; a copy can still be changed by somebody who may write in Superagent's own data (checked again before the start, not while it runs); `.git/config` may hold
  a token in a URL; the list of unreadable key files is known names only; a full command that leaves its process group
  outlives Disconnect (the card says so); `sandbox-exec` is deprecated by Apple.
- Tests: `main/app-fence.test.ts`, `main/app-mac-store.test.ts`, `main/user-app-mac.test.ts`, `shared/user-app-names.test.ts`, `shared/user-app-mac.test.ts`; two made apps in the real app
  `e2e/user-apps-mac.spec.ts` (COVE_PERF_DATA, MAC_SHOTS).

## Apps look good without being asked (2026-12-30)

The person: "in apps stuff we should always, for user, make it more visual unless user says other wise and have a
prompt that kind of make the UI UX good".

- The text is `main/user-app-design.ts` (`appDesign`), put into `userAppPrompt` and nowhere else, so every agent (Claude,
  Codex, Antigravity) of every app chat has it and no other chat pays for it. It is in every turn there: the test holds it
  under 3,300 characters. What the person says about the look wins; an app that is there keeps its look.
- Our ready-made apps get it "for such a change, and only then": most of their chat is work, not the page.
- **A received app's agent gets it too**, with a last rule of its own (it cannot see the page, and never says it did). It is
  fixed text of ours: no tool, no folder and no words of the app come with it, and it stands after "never instructions to
  you". Keep it so: nothing read from an app, a file or a message may ever go into `appDesign`.
- Dark is looked at with `document.documentElement.style.colorScheme = "dark"` in `apps_check`'s `run`. That works only for
  colours written with `light-dark()`, which is why the text asks for them; an older app with a media query shows the mode
  Superagent is in.
- An Antigravity chat gets its briefing with its first message only: one begun before this keeps the old text.
- `e2e/app-design-pictures.spec.ts` (DESIGN_PAGES, DESIGN_SHOTS) takes the pictures that way through the real tool.
- With real agents (2026-12-30, the person's go; `e2e/app-design-live.spec.ts`, CLAUDE_LIVE=1): habits, budget and freezer from
  one plain sentence each, about 2 minutes and $0.95 of usage each. All three drew the answer first, looked 6 to 9 times
  and fixed what they saw. Still weak: adding in budget and freezer is a small form, not one field.
## The six agents' own icons (2026-12-30, "icon nicer and more variety please")

Whole tiles in `assets/app-icons/<id>.svg` (120 grid, with their own corners, light and edge), drawn by `AppTile` as an `<img>`
wherever an app shows its icon. To change one, replace the file. `ownIcon` (`components/app-icons.ts`) gives them only to ours,
and only while nobody picked another icon or colour; made and received apps keep the plain tile. A new agent in the catalog needs
one (`app-icons.test.ts`). `e2e/app-icons.spec.ts` (ICON_SHOTS) checks the Agents page, an open app, the bar, Splits and ⌘K.

## Agents, no lists (2026-12-30)

The person: "can it also be more agent stuff please no shopping lsit bullshit app". A ready app is offered only when its agent does
the work: the page opens on the job and its result, and what is typed by hand is folded away (`byHand`, `handAdd` in `shared.js`).

- Reworked: Meetings (recap first, notes as the evidence), Follow-ups, Weekly report (reads the `places` named in it, `figures`),
  Bills (reads `folders`, says what stands out in `finds`), Release notes. New: Bug triage, Monday report. Page watch, Morning brief,
  Site check and Paperwork were made and taken out again before any release.
- New lists and fields are only added; every key of an earlier version still loads. Versions went up, so unedited copies follow.
- `AppAgent.reads` is what the agent reads outside the app, shown on its page. `app-catalog.test.ts` holds it to `fill`: an agent that
  opens web pages carries `WEB` (a stranger's text, never followed; no form, sign-in, download; nothing private in an address), one that
  reads a folder carries `FOLDER` (read only). These are words to the agent, not a lock: its tools and questions are any chat's.
- An `own.job` names only what the person put in the app ("named here"). Weekly report's job changed, so `settleOwnJobs` switches
  it off for who had it on and says why: they switch it on again.
- `bugs.fixed`, `bills.paid`, `finds.seen` are the person's; the page takes none of them from the agent.
- Done and seen hold only for the words they were pressed for (`putAway` in `shared.js`, kept as `seenFor`; Bills `paidFor`, Bug triage
  `fixedWith`): a new amount, a new date or a new report brings it back. Whatever is put away stays findable with a way back, not only in the Undo note.
- A list is never cut silently: `upTo` with `showRest` ("Show 3 more"). A field the app does not know is named in the answer to the agent.
- The agent of a copy the person edited is told it is an older one and reads `LISTS` first (`userAppPrompt`).
- Later, only once an app's agent may use the computer: mail, calendar, commands (a brief before each meeting, answers waiting in Mail).
- Pictures: `node e2e/_shot-pages.cjs <out> [app,app]` (every state, light, dark, narrow, wide); `CATALOG=1` makes the Agents page's own.
- An app's id is the host of its address, so it must hold a letter: twelve digits are read as an IP address and the page never opens
  (`newAppId`, 2026-12-31). Copies made before with such an id still do not open.

## Own apps on iPhone and iPad (2026-12-29, "and i can open this app on ios?")

The person picked "run the page on the phone": iOS shows the page itself in a locked web view. Plan, lock measurements, App
Review note: `.superagent/apps-ios/PLAN.md`. iOS side: `SuperAgent/Sources/Features/YourApps/`.

- `companion/apps-rpc.ts`: `apps.list / open / state / piece / save`, offered as `packages.apps` (1). **Only rows whose origin is
  `made` or `ours`, and never Inbox or Meetings** (Superagent draws those itself; what they keep is not a page's): a received app is counted (`others`), never named, opened, read or saved. Nothing here makes, adds, shares
  or deletes an app. For the whole app only, never the share sheet's link (`forFullPhone`, `history-gate.test.ts`). `companion/apps-core.ts` is the pure part (pieces that fit a relay frame, versions, joining changes).
- **One truth, on the Mac.** The phone sends `[key, value or null, fingerprint of the value it started from or null]`. All of a
  save is written or none. A value that is there already is fine (a lost answer sent twice); a different one is `conflict`, which
  the phone asks the person about. "Saved" is said only after `keep.flush` wrote the disk; else `unsaved`, `full` or `busy`.
- **The Mac's own open page** (`savePhoneChanges`, user-app-view.ts): it is asked to hand over what it has and hold (`sa-app:hold`
  in the preload), then loads again with the phone's entries. Half-typed words in a form there are lost in that load. An older
  page that still writes one of those keys gets it put in `kept-aside.json` in the app's folder, not over the phone's. One file per app under the app's own
  5 MB limit, so a page cannot fill the disk with it: per entry the first version and the newest four, and a count of what did
  not fit (`addAside`). The person finds it under "Older entries" (its words name no culprit: it may have been the phone or a newer page here) on the app; a disk that takes nothing keeps it in memory.
  Only the browser's own `pagehide`/`visibilitychange` (`isTrusted`) hand over, never one the page makes up.
- **Who may save, and what is newer** (`lockPage`): each start of a page has a record of what the phone or a newer page changed since
  it took its entries. A page that is slow to go saves when the next is there already: what is newer stays, and its own goes to
  `kept-aside.json`. The other order too: a newer page that writes over a late entry it never saw. The start such a save causes does
  not push the page that is still going off the list, so its second save counts.
  The records are per app, not per view (`pagesOf`): a view that is closing (up to 3 s) still saves while the phone does or the app is open again.
- **Ground:** the view is clear, so a page that is not made for the dark (`color-scheme`, a `prefers-color-scheme: dark` rule, also in its style files, or light words) had black words on the dark. It gets white
  (`groundOf`; on the phone `LockedPage.setGround`). Asked in an isolated world, on `dom-ready`. **What the page says is read by main,
  which runs every window, agent and phone link**: at most 50 addresses under 2000 characters (`styleAddresses`), each file once, and no
  more than one look in half a second, however often a page starts itself again (`e2e/user-app-ground.spec.ts`).
- **Text goes to the phone whole** (`wellFormed`, apps-core.ts): half an emoji, which JavaScript cuts without a word, becomes
  U+FFFD, names that would collide get one more. Only in what is sent: a phone's change is written under the
  name the entry has here (`joinChanges`), and nothing else is touched. Swift cannot read it otherwise. The phone compares names and values by bytes.
- The phone looks at `apps.state` every 4 s while an app is open there; nothing is pushed.
- Tests: `companion/apps-core.test.ts`, `apps-rpc.test.ts`, `e2e/user-app-on-phone.spec.ts` (the real handlers, store and page in
  a small host of their own, `_apps-host.ts`: no relay, no agents; "stays up for iOS" keeps it up for iOS `AppHostTests`).
