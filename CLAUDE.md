# Working in this repo

The Mac app. `app/` is the Electron project (main / preload / renderer); the
iOS companion and the relay are separate repos beside this one, so a checkout
of only this repo does not have them.

## Releasing — the version is the trigger, not the push

Pushing to `main` releases nothing on its own. A release starts when
`app/package.json`'s **version** changes:

1. bump `version` in `app/package.json`
2. write `app/notes-<version>.md` — the release script refuses without it
3. commit both and push to `main`

`.github/workflows/release.yml` then builds, signs, notarizes, staples and
publishes on a macOS runner. Proven working since 1.9.1-beta.18; all five
secrets are set (`MAC_CERT_P12_BASE64`, `MAC_CERT_PASSWORD`, `APPLE_ID`,
`APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`).

**The channel is the version, not a branch.** `1.9.1-beta.19` publishes as a
GitHub prerelease — the beta channel, which only clients opted into prereleases
see. A plain `1.9.2` publishes as latest, for everyone. Both come off `main`.

`cd app && npm run release` still does the same thing locally and is the
fallback if CI is broken. Never both for one version: they race for the same
tag (CI skips if the tag already exists). Locally you need
`source ~/.nvm/nvm.sh` for node, and `export PATH="/opt/homebrew/bin:$PATH"`
for `gh` — without the latter the script stops with "gh is not installed".

Notarization is an Apple round trip of several minutes. The script verifies
rather than trusting exit codes, and stops BEFORE publishing when something is
off, so a failure there has shipped nothing and a re-run is safe.

### Betas and stable both come off `main`

2.0.0 shipped as stable on 2026-10-22 and the `2.0.0` branch was merged and
deleted. A beta is a prerelease version (`2.0.1-beta.1`) bumped on `main`; a
stable is a plain version. If a long-lived branch is ever needed again, cut
from it with `gh workflow run release.yml --ref <branch>` (pushes to other
branches do not start a release); the script tags the commit it built.

## Setting up (onboarding, 2026-12-11)

"remove dot from onboard", "i should be able to skip", "onboard is way too long", "it should stay steady".
Two steps in ONE fixed frame (`components/Onboarding.tsx`, `onboarding-frame.css`): 1 Your agents (Claude Code,
Codex, Antigravity/Gemini with their real state from `envDetect`, Install / Sign in in place; ALWAYS shown, even
when one is connected), 2 The Conductor (`useConductorStep` in OnboardingConductor.tsx: start it for the first
project or choose a folder). The frame's size and place depend only on the window; header (step, Skip setup) and
footer (dots, Skip, secondary, primary) are the same elements on every step. One picture, `OnboardingExample`,
stays mounted and lights up the step's part (`data-focus`); the words cross-fade (old out 130 ms, new in after).
Return = the primary (not on a focused control, never on key repeat), Esc = Skip; focus is dropped on a step
change so a second Return cannot press the next step's button. Gone from setting up, reachable in place: the tour
(Settings → About, no dot slide), lid / computer use (Settings; computer use asks on first use), the dot
(Settings only), Apple Mail (the in-app `connections-offer` line, `cove.connectionsOffered` is no longer set by
setting up). e2e `onboarding-frame.spec.ts` (frame and footer measured per step at 1440x900 and 800x500, the
picture's element across the change, per-frame opacities; ONB_SHOTS=<dir>, ONB_REAL=1 for the Mac's real agents).

## The Terminal pane (2026-12-16, Niels: "a native terminal in Superagent … to unlock certain databases")

The person's OWN shell beside the chat, like the board: desk toolbar button "Terminal", View → Toggle Terminal
(⌃`), ⌘K "Toggle terminal". `components/TerminalPane.tsx` (xterm.js, own `terminal.css`, colours in
`lib/terminal-theme.ts`, light and dark) draws; `main/terminal-core.ts` (the manager, no Electron, tested with a fake
pty) + `main/terminal.ts` (IPC, node-pty) run; `shared/terminal.ts` the rules (shell, environment, kept output).

- A login shell (`$SHELL -l`) in the chat's folder or worktree (`filesRoot`), up to 8 tabs per conversation, 10k lines of
  scrollback; the shells live in MAIN and outlive the pane and a chat switch (the pane repaints from 400 KB of kept
  output, `term:kept`); killed when the chat or project is deleted (`terminal-gone.ts`, called from store.ts) and at quit.
  A shell that ends says so; Return starts a new one. The pane is a `surface` like the board (a file opened closes it);
  it can sit beside the simulator. State `termOpen:<deskKey>` in localStorage.
- **Safe**: no MCP tool, hook or CLI path reaches it. Its six `term:*` channels answer only the main window's top frame
  (`fromMainWindow`; `terminal-safety.test.ts` scans for it and for any other file touching them). The shell's environment
  drops `COVE_*`, `ELECTRON_*`, `CLAUDE_CODE_*`, `ANTHROPIC_*`, `NODE_OPTIONS` (`termEnv`). Computer use now works INSIDE
  Superagent's window (see "Inside Superagent itself"), so the pane's root carries `data-agent-off`: a refused region for
  clicks, keys, fill and accessibility, and a focused xterm counts as focus in a refused region (e2e asserts
  `__agentGuard()` covers the pane and reports `focusIn`; `agent-guard-marks.test.ts` fails for any file that calls
  `termWrite` / `termCreate` without a mark). Remote control (the phone) still refuses every Superagent window. Honest limit: an agent's own shell runs as the same user and can start processes
  of its own; it cannot type into or read THIS pty.
- **Packaging**: node-pty 1.1.0 ships N-API prebuilds for darwin-arm64/x64 (no rebuild; `npmRebuild: false` stays).
  `asarUnpack` has `**/node_modules/node-pty/prebuilds/**`; `spawn-helper` must be executable: `scripts/fix-node-pty.mjs`
  runs at postinstall and in `build:mac`, and `terminal-helper.ts` repairs it before each spawn ("posix_spawnp failed" was
  exactly this). Checked 2026-12-16: `electron-builder --mac --dir` keeps pty.node + an executable spawn-helper in
  `app.asar.unpacked`, and Electron 39 in node mode spawns a login shell through `app.asar/node_modules/node-pty`. NOT
  checked locally: the Developer ID signed / notarized result (ad-hoc + hardened runtime breaks even Electron's own framework
  here); electron-builder signs every nested Mach-O with the app's identity as it does `keychain.node`, so library validation
  should pass: look at the first release's Terminal by hand.
- Tests: `shared/terminal.test.ts`, `main/terminal-core.test.ts` (also the real node-pty), `main/terminal-safety.test.ts`;
  real data `e2e/terminal-real.spec.ts` (COVE_PERF_DATA a clone, TERM_SHOTS: shell, colours, tabs, paste, resize, the same
  pid after leaving the chat, exit + restart, light and dark).

## Auto-allow and the injection check (2026-12-16)

Auto-allow (per Conductor) answers the agents' permission prompts (`shared/auto-allow.ts`). It never answers the
prompt-injection check (a turn that read web or email content, `guardrail.ts`), computer use, saved logins, mail sends,
phone remote control or Superagent's own asks; a card that waits says why (`heldReason`, the note under the request).
Injection-check cards carry "Allow the rest of this turn" (`turnTrust`: only for that kind, resets on the next prompt).
With Auto-allow on, an ORDINARY action after a read passes without a card (`shared/injection-risk.ts`
`riskAfterRead`, wired in `judgePreTool`): an edit of a normal file inside the agent's folder, or a plain command
(a short allowlist: ls cat grep sed `s///` / `Np`, find, git status/diff/log/show/add <named files>, mkdir touch cp mv,
echo…). Everything it cannot show to be ordinary asks: network, deletion, installs, scripts, `git commit`/push, files
that run code (package.json, hooks, CI, `*.config.*`, CLAUDE.md…), anything outside the folder. The lexer allows only plain
characters outside quotes and refuses what the shell gives meaning to. Three independent bypass reviews shaped it; accepted
limits: ordinary SOURCE edited now can run in a later untainted turn, and a glob can read a symlink that already points
outside the project. `agents.log` has `approval-card`, `auto-allow-held`, `injection-quiet` lines. Tests:
`shared/injection-risk.test.ts`, `main/real-path.test.ts`; real data `e2e/held-real.spec.ts` (COVE_PERF_DATA, AA_SHOTS).

## What's new (2026-12-17, "add also intro onboard for new feature in whats new, like dot feature")

After an update a calm card in the bottom-left corner shows each new feature once (`components/WhatsNew.tsx`,
`whats-new.css`; entries and rules in `lib/whats-new.ts`). **Adding the next feature is one entry at the top of
`WHATS_NEW`**: a new `id` (never reused; "seen" is kv-free localStorage `cove.whatsNewSeen`), kicker, title, one or
two lines, a `scene` drawn in WhatsNew.tsx's `SCENES` (268x136, scaled to the card), an optional `action` ("Try it"),
`betaOnly` for features still behind the beta (shown only on a `-beta` build). × or Got it marks every entry of that
run seen; setting up for the first time marks all seen (App's onboarding `onDone`), so new people get the tour, not
this. It never blocks: no overlay, hidden while the tour or Settings is open, 2.5 s after launch, sized to the
sidebar and lifted above any message box it would cover (`placeCard`). Tests `lib/whats-new.test.ts`; real data
`e2e/whats-new-real.spec.ts` (COVE_PERF_DATA, WHATSNEW_SHOTS: light, dark, folded sidebar, Try it, Got it + reload).

## Every feature has a tool (2026-12-17, "every function in superagent should be able to have tool call or mcp")

Audit and gap list: `.superagent/tool-coverage/GAPS.md`. `main/app-tools-more.ts` (registered from `registerAppTools`)
adds app_archive_chat, app_archived, app_favorite_chat, app_duplicate_chat, app_move_chat, app_workspaces,
app_workspace, app_archive_project, app_board_remove, contacts_remove, app_skills, app_about, app_set_setting;
app_open_view gained today / routines / archived and a Settings `section`.

- **One code path**: a tool calls the function the window's IPC handler or menu calls. Logic that lived inline in
  index.ts / store.ts moved out for it: `chat-actions.ts` (duplicateAndShow, moveChatToSpaceAndTell,
  moveChatToProject, archiveProjectChecked), store's `spacesChanged` / `removeCardAndTell` / `announceBoard`,
  disk-sweep's `setAutoClean`. The theme goes to the window (`app:set-theme`) and through state.ts `setTheme`.
- **Guards kept**: deleting (a workspace, board items, contacts) asks through `requestApproval`; a conversation never
  archives / moves itself; a Conductor's Main or agent is refused by archive / move / duplicate (`conductorRole`: the
  window offers none of these for them). `SEALED_SETTINGS` (computer use, accounts, Auto-allow, self-answer, logins,
  phone, connections) are refused with where the person changes them. No tool for the Terminal pane.
- Projects are found in EVERY workspace (`allProjects` in dot-projects.ts) for tools that do not change the screen
  (these, and app_board*/rename/icon).
- **Batch 2** (`main/app-tools-manage.ts`): app_group (list / create / rename / color / collapse / move / file a project /
  delete asks), app_add_project (asks; `refusedProjectFolder` refuses `/`, home, system and Library folders),
  app_delete_project (asks; `chat-actions.ts removeProject` stops the agents, drops the browser panes, the folder on disk is
  untouched), app_routine_edit (`updateRoutineAndTell`), app_split (`app:split` to the window's `openBeside`), app_mark_chat
  (`chat:mark`), app_clean_disk. app_set_setting gained accent, links_open_in, keep_clis_updated (the window writes them:
  `app:set-accent` / `app:set-pref`, an allowlist in App.tsx). `agent_browser`, `lid_awake`, `beta_updates` are sealed too.
  app_open_project / app_new_chat / app_open_view find projects in every workspace and switch to it (`revealSpaceOf`).
  Shared with the window now: store's `createGroupFirst`, `moveWorkspaceToGroup`, `moveGroupTo`.
- Real data: `e2e/app-tools-more-real.spec.ts` (COVE_PERF_DATA a clone, TOOLS_SHOTS, TOOLS_PROJECT; quiet run). It does NOT run
  app_clean_disk: on a copy it would still sweep this Mac's real build folders.
  `e2e/app-tools.spec.ts` fails 10 tests in a quiet run on origin/main too (they need a visible window).

## The dot

`src/main/dot.ts` is a second window: a frameless, transparent, always-on-top
panel with a tile in its corner, loaded from the same page with `#dot`
(`src/renderer/src/dot/`). Two things follow for anything that counts windows:

- It is not the app's window. Use `isDotWindow()` rather than assuming
  `BrowserWindow.getAllWindows()` is one window, or that an empty list means the
  app is closed.
- It is not created in a test run unless `COVE_E2E_DOT=1`, because a second
  window would be "the first window" to other specs. `e2e/dot.spec.ts` sets it;
  `e2e/dot-live.spec.ts` (`CLAUDE_LIVE=1`) asks a real agent.

### Superagent Control lives in the menu bar (2026-12-17, "dot can live inside the top toolbar", "can it also speak back")

The menu-bar icon (`main/tray.ts`, glyphs in `tray-glyph.ts`) IS Superagent Control: four states (idle, listening, working,
needs you; `shared/dot-bar.ts` `barState`). A click opens the panel (`#dot-bar` window, `barWin` in dot.ts, anchored under
the icon by `panelBounds`); press and hold talks, release sends (`HOLD_MS`, `holdTalkStart/End`; a click right behind a
hold is ignored); right-click = menu (Let Superagent Control use this Mac = the on/off switch, Mute spoken replies, Stop, Settings…).
The corner tile is the optional "Also float on screen" (`dot.float`; `migrateDotSettings` keeps it on for anyone who had
the Dot, and turns the Dot on for anyone who had Computer use on). Settings → General has ONE group "Superagent Control"
(`#settings-dot-group`, inside the AgentFence). `dotWindowNumbers()` covers both windows, so the stream leaves the panel
out too. **Menu events reach the window only as `menu:<action>` channels** (preload `onMenu` list): `broadcastToWindows('menu',
…)` goes nowhere. Spoken replies: renderer decides (`shared/speak.ts` `shouldSpeak`: spoken request = spoken answer, typed
= silent, mute), main speaks with `say` (`main/dot-speak.ts`, `COVE_E2E_SAY_LOG`), the mic stays off meanwhile, a click on
the icon / Esc / Stop cuts it. Test hooks (`COVE_E2E_DOT=1`): `globalThis.trayTest`, `globalThis.dotNumbers`. e2e
`dot-bar.spec.ts` (SHOTS=<dir>). Not verified without a real Mac: Electron's `mouse-down`/`mouse-up` on a real tray icon.

## Dictate anywhere (2026-12-17, "like Wispr Flow, shaped by where I write, run locally"; beta only)

Press ⌃⌥ D in any app, speak, press again: the words are shaped for the place (email, chat, code, terminal, notes,
document, search, web form) and typed into the focused field. Design, limits and next steps:
`.superagent/dictation-everywhere/DESIGN.md`. `shared/dictation-context.ts` classifies the place and builds the
rules (tests), `main/dictate-anywhere-core.ts` is the state machine (fakes, tests), `main/dictate-anywhere.ts` the
wiring, `native/focusctx.swift` reads WHERE (never the text) and inserts (AXSelectedText, else ⌘V with the
clipboard restored; refuses password fields; tied to the app's pid). The listening is the menu-bar page's mic code
(`barPageForDictation`, `dictate-anywhere:cmd` / `:reply`); the rewrite is Apple's ON-DEVICE model or plain rules:
nothing leaves the Mac, the Dot's Claude cleanup is not used. Off until Settings → Superagent Control → "Dictate
anywhere" (kv `dictate.anywhere`); beta only through `dotAvailable()`. Press/press, not hold: `globalShortcut` has no
key-up. Opt-in real model check: `FM_BIN=<fm> DICT_OUT=<file> npx vitest run src/shared/dictation-context-real.test.ts`.
The Settings row shows on any beta, with Superagent Control on or off (it listens through its own hidden page),
never on a stable: `e2e/dictate-anywhere-settings-real.spec.ts` (COVE_PERF_DATA, DICT_SHOTS; launches the build as
2.1.32 and 2.1.33-beta.1). Everything after the microphone on a real Mac: `DICT_REAL=1 [FM_BIN=native/fm] npx vitest
run src/main/dictate-anywhere-real.test.ts` with the caret in a text field (real focusctx ctx + insert). NOT verified
yet: typing into a real TextEdit / Mail / Messages / Gmail / Slack field (needs computer use on or a person), the hidden
page's microphone with a real voice, the Accessibility prompt.

**Conductor pane switches** (2026-12-18): the full agents list and the compact column both stay mounted, the one not
shown inside React's `<Activity mode="hidden">` (ChatDesk `cdPanel`, memoised; Main keeps a hidden desk when only the
file tree is open, `deskKept`), so opening or closing the Browser, To-dos or Files only shows and hides. The overlay
guard (`overlay-guard.ts`) walks each changed subtree once per mutation batch (`outermost`) and skips `display: none`
subtrees. Cards no longer redraw on Main's browser toggle (ConductorPanel reads only the agents' `browserOpen`) or on a
list shown again (BrowsingHint / RunningMini clocks change only when what they show changes). Measure:
`PERF=1 PERF_ONLY_PANES=1 COVE_PERF_DATA=… npx playwright test e2e/perf/click-perf.spec.ts` (a pane saved open is
closed first).

## PR Auto-Fix guard (2026-12-18)

An auto-fix agent (`main/pr-autofix.ts`, rules `shared/pr-autofix.ts`) may not merge, change CI or reach past its
branch: `guardFixerCommand` refuses `bash -c` / `sh -c` / `eval`, the GraphQL merge, and `workflowShellWrite` any shell
write into `.github/workflows` (redirects, sed/perl -i, cp/mv/tee/rm…, git apply/checkout/restore…, interpreters);
`fixerBeforeWrite` refuses Edit/Write there. The armed fixers are kept in kv `prAutofix.fixers` (main-owned,
`setFixerStore` from index.ts), so a restart does not drop the guard. Still open (board): Codex / Antigravity tool
names, arming on a paraphrased brief. Tests `shared/pr-autofix.test.ts`, `main/pr-autofix.test.ts`.

## Apple's models for the fast jobs (2026-12-17, "why are we not supporting PCC!!!")

`native/fm.swift` (Foundation Models over stdio, built by `native/build.sh`, shipped as `fm`) and
`main/apple-model.ts` (main only; rules in `shared/apple-model.ts`). On-device `SystemLanguageModel`
(macOS 26+, Apple Silicon, Apple Intelligence on): chat titles (`suggestTitle`) and agent retitles try it
first, then the chat's CLI as before; Superagent Control's panel (`dot:quick`) shows its first words
while the agent starts: a short direct answer only for general questions (`mayAnswerDirectly`, a fixed
rule: the small model invents answers about "this build" otherwise), else a "doing" line; spoken
requests hear it too. Measured here: first words median 548 ms over IPC (10 requests), titles 462 ms
median on 30 real chats; the CLI one-shot took 7.6-8.8 s. **PCC** (`PrivateCloudComputeLanguageModel`,
macOS 27+) is compiled in when the SDK has it (`-D HAS_PCC`) but the app never touches it unless
`COVE_APPLE_PCC=1`: without Apple's managed entitlement every request fails (ModelManagerError 1046),
and iOS even ends the app. The status call skips PCC unless asked. Off: kv `apple.model` = '0',
`COVE_APPLE_MODEL=0`; test runs only with `COVE_E2E_APPLE=1`. Tests: `shared/apple-model.test.ts`,
`main/apple-model-helper.test.ts` (the real helper, skips without it), e2e `dot-quick.spec.ts`
(real model, DOTQ_SHOTS). The entitlement request: `.superagent/apple-intelligence/PCC-REQUEST.md`.

**In the model menu** (2026-12-18, "Apple Intelligence / PCC as a choosable model … honest unavailable state
elsewhere"): every chat's Model menu ends with an APPLE section, "Apple Intelligence" (`apple:on-device`) and
"Apple Private Cloud" (`apple:pcc`) (`shared/apple-chat.ts` rows and words, IPC `apple:models` asked each time
the menu opens). A row this Mac cannot use stays visible, greyed, with why (no Apple silicon / macOS 26, Apple
Intelligence off: a click opens its System Settings pane, still downloading, PCC: "Not in this build yet: Apple
has to approve…", macOS 27, allowance used up). Picked, the chat runs on `main/apple/session.ts` instead of a CLI
(dispatch in `startAgent`, any provider; `modelBelongsTo` accepts the two values): one fm request per message,
streamed as stream-json, chat only (no tools, files or pictures), the conversation kept per session id for
respawns, a lost resume gets the app's recap. The helper reports PCC `notEntitled` from its own signature
without touching PCC, so the app always asks for PCC's state now (`COVE_APPLE_PCC=0` stops that). A PCC answer
that fell back to this Mac says so in the reply. Tests `shared/apple-chat.test.ts`, `main/apple/session.test.ts`;
real data + real model `e2e/apple-models-real.spec.ts` (COVE_PERF_DATA, APPLE_SHOTS, APPLE_PROJECT). Shipped
builds have no PCC: the Developer ID profile Apple issues for `dev.superagent.app.fm` carries no PCC entitlement
(checked 2026-12-18), so it waits on Apple (`native/PCC.md`). **On a Mac registered on the team it works today**:
`python3 native/install-pcc-helper.py <development .provisionprofile>` builds fm with PCC, signs it with the profile's
Apple Development certificate and puts `SuperagentFM.app` in `<userData>/pcc/`; `localPccHelper` in apple-model.ts
uses it instead of the bundled `fm` only when `codesign` verifies it with team TNNFV3EQZN, identifier
`dev.superagent.app.fm` and the PCC entitlement (anything else there is never started). Then the PCC row is live.
Checked 2026-12-18 in the app on real data: `asked=pcc model=pcc firstMs=717` in agents.log (`apple-answer` lines;
APPLE_PCC_HELPER=<that .app> in the e2e).

## Split view (2.1)

Up to eight conversations in the window at once (`lib/split.ts` for the model
and maths, `state.ts` for the store slice, `SplitLayer.tsx`, `SplitsSection.tsx`,
`lib/split-drag.ts`).

- A chat's agent lives inside its mounted `<EasyChat>`; remounting it stops the
  agent. So `WorkspaceView` keeps ONE stable keyed list of `ChatDesk`s (one per
  mounted conversation) and split view only positions them. Never render a
  chat's desk from two places, and never move it between parents.
- The focused window's chat IS the active chat (`activeChatId`). One
  subscription at the bottom of `state.ts` keeps them in agreement: showing a
  chat that is in the split focuses its window, any other chat leaves the split
  (it waits under Splits in the sidebar). Do not add split checks to callers.
- `visible` means on screen; `focused` means keys, paste, dictation and menu
  commands go here. With a split several desks are visible and one is focused;
  a global listener that should fire once must gate on `focused`.
- Native views (browser, simulator) sit above the HTML and follow it by
  measuring; split view dispatches `cove:layout-moved` every frame while windows
  glide so they keep up. Anything drawn over them needs the overlay lock.
- A window narrower than `MINI_BELOW` shows its browser or simulator as a mini
  inside that window (`MiniPane`); the page is the desktop layout zoomed to fit.

## Browser first (2.1.3)

The page fills the desk and the chat floats over it, in the bottom-right corner
(`src/main/float-chat.ts`, `src/renderer/src/float/FloatChat.tsx`,
`src/shared/float-chat.ts`). Turned on with the Side by side / Browser first
switch in the desk toolbar or ⌘⇧B; ⌘J opens the box, ⌘⇧J the whole chat.

- The page is a native view, above all of the window's HTML, so the floating
  chat is a view of its own (`#float`, transparent), kept above every page view
  by `overlay-stack.ts`: whoever attaches a page view calls `raiseOverlays`.
- A view takes every click in its rectangle, transparent or not, so the float
  view is only as big as what it shows: FloatChat asks for its size
  (`float:size`), growing before an opening animation and shrinking after a
  closing one. Main anchors it in the page's bottom-right (`floatBounds`).
- The agent stays in the chat's `<EasyChat>`, which stays mounted (its column is
  0 wide). It sends what to show (`float:state`: plain-text messages, working,
  one line of status, whether it waits on the user); typed text comes back as
  `float:action` → `cove:float-send` → `submitRef`. A permission or question the
  float cannot answer shows "asking you something" with a way to side by side.
- ChatDesk sends where (`float:place`, the page below its address bar) and takes
  it down while anything of the app is over the desk (`overlayCount`), in a
  split, or when the surface is not a page.
- e2e: `browser-first.spec.ts` (SHOT=1 saves the layers;
  `scripts/_compose-layers.py` stacks them into one picture: a page screenshot
  alone shows none of the native views).

## Links and the agents' browser: Superagent's browser by default (2026-12-01)

The person: "default should be superagent browser", for agents and for links they click.

- **Links** (`shared/link-open.ts` the rule, `renderer/src/lib/link-clicks.ts` one capture-phase
  click listener, `main/links.ts`): a web link (http/https, localhost too) clicked in a chat desk
  (`[data-link-ws]` on ChatDesk: replies, reports, the Conductor's chat and cards, ask cards, the
  board, a file viewer) opens in that chat's pane (`openUrl`; a docked agent's in the Conductor's).
  ⌘-click, Settings → General → Browser "Open links in: System browser", or a link outside any desk
  (Settings, start screen) goes to the Mac's browser (`link:open-external`, http(s) only). The app's
  right-click menu on a link adds Open in Superagent Browser / Open in Default Browser
  (`appContextTemplate`). mailto:, file: and deep links are left alone. An address in an ask
  card's question or `next` line is a link too (`LinkText` in Choices.tsx). A test run
  (`COVE_USER_DATA`, unpackaged) records system-browser opens instead (`link:opened-externally`).
- **Agents** start on the built-in browser (`browserFor`); "Agents use: My browser"
  (`cove.agentBrowser` = 'yours') makes their own the default for chats that never chose. **The agent switches its own
  chat's browser** (2026-12-12, "agent should be able to switch the browser!"): `browser_use('yours', site)` moves it to
  the person's Brave/Chrome/Edge when a site needs their sign-ins (saved logins via `sign_in` stay first), `browser_use('built-in')`
  moves it back; the pill follows at once and the chat gets one quiet line ("Switched to Brave for namecheap.com", `switchLine`).
  No card, and the agent never asks the person to flip the pill (prompt + tool text). It stays put only when the person's last
  message points at the pane ("open here") or refuses their browser (`decideBrowserUse`). A Conductor's brief or follow-up is never
  "the person speaking" (`noteConductorSend`), nor is a `[Superagent]` notice. Real data: `e2e/browser-switch-real.spec.ts`
  (COVE_PERF_DATA, BSW_SHOTS, BSW_PROJECT). `browser:*` kv keys are
  main-owned (`shared/kv-owned.ts`): the window's stale copy used to be written back at every start,
  so a chat moved back to the built-in browser returned to Brave. `resetBrowserPicksOnce` (kv
  `migrated.browserDefault-2026-12`) put every stored Brave/Chrome/Edge pick back to the default once
  (23 on the person's Mac).
- e2e: `link-open.spec.ts` (new chat built-in, click → pane, ⌘-click → system, ask-card link, the
  setting; SHOTS=<dir>), `browser-ask.spec.ts` (the card); real data `link-open-real.spec.ts`
  (COVE_PERF_DATA on a clone, LINK_SHOTS, LINK_PROJECT; layers composed by `_compose-layers.py`).

## Simulator handoff (2026-12-08, "it confuses that the simulator is occupied")

#201 and #109 were finished yet held the iPhone simulator for ~8 h (owner kept 24 h, released only when the agent's
state was exactly Done or after 30 min, idle shutdown skipped any device a pane mirrors), and #202 got a bare "occupied".
Findings: `.superagent/sim-handoff/FINDINGS.md`. Now (`shared/sim-handoff.ts` the rules and words, `main/sim-handoff.ts` the work):
a holder is working / running a test (never taken from: the asker waits in a visible queue, "waiting for the iPhone
simulator, held by #201 (working)", also in the build-slot view as `simboot`) or idle / finished / closed (handed over at once,
a pane showing it does not hold it). `ownSim` in mcp.ts runs `waitForSimulator` instead of the old busy error; a turn end
with nothing running on the device releases it at once (`releaseAtTurnEnd`); `roomForBoot` no longer waits 3 minutes. Main's
state block lists each simulator with its holder and who waits (`simHoldLines`, FREE TO TAKE for a finished/idle holder);
`conductor_free_simulator` frees one now. Tests: `shared/sim-handoff.test.ts`, `main/sim-handoff-flow.test.ts` (3 agents, 1 iPhone;
SIM_HANDOFF_NAMES / SIM_HANDOFF_OUT for real names from a data_copy clone).

## Computer use

`src/main/computer-use.ts` (permissions, screenshots, consent, ⌥Esc),
`src/main/computer-tools.ts` (the agent's `computer_*` tools) and
`native/cuse.c` (the helper that posts mouse and keyboard events, built by
`native/build.sh` and shipped beside `simfb`). Off unless the user turns it on.

- CI runs `npm test` BEFORE the native helper is built, so a unit test that
  needs `native/cuse` must skip itself when it is absent (see `helperBuilt` in
  `computer-use.test.ts`). 2.0.0-beta.13's first release run failed on exactly
  this. To check locally: move `native/cuse` aside and run `npm test`.
- Never post real events from a test. `cuse --dry` parses and echoes without
  posting, and is what `cuse-helper.test.ts` runs.
- `systemPreferences.getMediaAccessStatus('screen')` can say granted when a
  capture still fails (until a restart). `computer:check` really tries; trust
  that, not the status.
- It refuses to act or look while a password manager, Keychain or the lock
  screen is in front (`offLimitsApp` in `shared/computer-use.ts`, asked through
  `lsappinfo`). A locked Mac reports `com.apple.loginwindow` in front, so a
  manual try from a locked machine is refused; that is the guard, not a bug.
- **A phone's yes to "use your Mac"** (`approval.answer` with `faceId`) is taken only
  when the phone ran Face ID or its passcode for that request (`phoneVerified` in
  `resolveGate`); without it the Mac refuses (`gateIsMacOnly`). It cannot trust the rest
  of the turn, and the Mac shows a notification that the phone allowed it. A flag the
  phone sets itself is not proof (a compromised paired phone could send it): the check
  stops an unlocked phone in someone else's hand, not a hostile one.
- Its tools share the `computer_` prefix with the Computer chat's own (which
  arrange Superagent's windows, in `mcp.ts`). A name used twice stops that
  chat's tool server: `COMPUTER_TOOL_NAMES` and a test keep them apart.
- Each action is checked against the app it would touch: for the mouse, the
  window under the point (`cuse at X Y`), for keys the app in front. That app
  must not be off limits (built-in list, the user's list) and must have been
  approved for the conversation (`appsToAsk`).
- **Inside Superagent itself (2026-12-16, "skydive feature should be able to control everything in
  superagent as well")**: Superagent is an app like any other (sidebar, chats, Conductor, most Settings
  pages, board, browser pane; clicks, keys, `read_ui`/`press`/`fill` from behind), EXCEPT where an agent
  could approve or widen its own powers. `shared/self-guard.ts` (pure rules + tests), `main/self-guard.ts`
  (asks the window on EVERY action, fails closed), `renderer/src/lib/agent-guard.ts` (`window.__agentGuard()`),
  and the helper's `--self X,Y,W,H --deny rects` mode.
  - Refused regions are MARKED in the markup: `data-agent-off` (+ `data-agent-pending` while something waits
    on the person) on permission buttons, ask choices, cards; `AgentFence` / `AgentFence end` pairs in Settings
    around Computer use (with the keep-out list), Accounts (`AgentsPanel`) and Auto-allow; whole pages sealed with
    `data-agent-sealed` (Logins, Phone/Remote control, Connections). A class list in agent-guard.ts is a second
    net (`.perm-btns`, `.easy-guard`, `.login-offer`, `.sign-in-*`, `.aps`, `.cr-question`…): a NEW card must carry
    `data-agent-off`, never rely on the net.
  - Mouse: the point must be in the main BrowserWindow's own CGWindowID (`at` reports `win`), layer 0, inside its
    content area (not the title bar), outside regions. Dialogs (Allow / code / quit anyway), the dot, the banner,
    popup and context menus, and Superagent's menu bar are refused. For click/drag the pointer goes there first
    and the window is asked AGAIN (a card that appeared under the point is not clicked).
  - Keys: only when the main window and its webContents have the keyboard; focus not in a refused region; `type`
    only into a text field and no control characters (a typed Tab then Return would press a button); ⌘/⌃/⌥ chords
    only from `SAFE_CHORDS` (⌘A C V X Z ⇧⌘Z F: ⌘Q, ⌘W, ⌘, and ⌘↩ are refused); Esc and digits refused while a request
    or question is pending; nothing while the person typed in the last 8 s (the agent's own keys are told apart by
    when its last key action ended, `personIsTyping`).
  - Accessibility: the helper reads/presses only inside the one AX window whose frame is the main window's, skips
    sheets, dialogs and popovers, never the menu bar (`axmenu` refused), and numbers only controls outside the deny
    regions, so a refused control has no index. Without `--self` it returns nothing for Superagent's own pid.
  - "Superagent" by name means THIS process (`runningApp` self case), not another copy of the bundle id.
  - Not covered by regions: native views above the DOM (browser pane pages, float chat, simulator) are not marked;
    page content there is an agent's normal browser. Known residual: the few ms between the second window ask and
    the click being posted.
  - Tests: `shared/self-guard.test.ts`, `main/self-guard.test.ts`, `computer-use.test.ts`; real app
    `e2e/computer-self.spec.ts` (SELF_E2E=1, COVE_PERF_DATA clone, SELF_SHOTS; from behind so nothing of the
    Mac is touched).
- `cuse` posts nothing unless its parent process is Superagent with a window
  (`from_superagent` in `cuse.c`), so it cannot be run from an agent's shell.
  `cuse parent`, `at` and `windows` post nothing and can be run from anywhere.
  `computer-guard.ts` blocks the other shell routes (AppleScript, screencapture…)
  in the pre-tool hook. It is a list of known ways, not a proof.
- `computer.enabled` and the keep-out list are read from the store once and
  then held in memory, changed only through IPC: the store's file is writable
  by an agent's shell. Do not go back to reading them with `kvGet` each time.
- **Live stream (T3, 2026-12-16)**: `native/screenstream.m` (ScreenCaptureKit, 15 fps, no cursor,
  frames in memory only, refuses unless Superagent started it, exits when stdin closes) and
  `src/main/screen-stream.ts` (the client). While a conversation has a yes and looks or acts,
  `takeScreenshot` reads the newest frame (only when it shows the screen as of a moment after the
  windows were listed, `frameUsable`; same `onlyAllowed` covering) and `settleAfterAction` ends on
  its change events (`settleFromChanges`: moved then 110 ms quiet, never under 250 ms for what can
  open a window (`stableFloor`: a button's pressed look comes first); nothing moved = the old fixed
  pause; already moving before the action = the old fixed pause). The frame's moment is taken AFTER
  the listing (`listedAt`) and a stream frame always gets the after-listing check (`before ?? []`). Changes where Superagent's own
  window or the menu bar is ON TOP are ignored by the helper (`not_the_apps`: the window list,
  cached 150 ms; its chats animate all the time). By the window on top, not by rectangle: a
  rectangle test let Superagent's big window behind the worked-in app swallow that app's changes.
  A see-through overlay as large as a display above the apps (the Dock keeps one at layer 20) is
  looked under. Real app, 2026-12-16 (Safari in front, the person's Superagent behind): click step
  474 ms (settle 263, look 191) vs ~1010 before (450 pause + ~560 capture look); typing 340 vs ~810. Stops
  after 60 s unused, on lock / user switch, Stop, and when no conversation has a yes; the dot is
  left out of frames (`dotWindowNumbers`, trusted only after the helper's `excluded` for that
  request's number, sent only when every window was found; older frames are forgotten; unanswered
  5 s = start over, `stuck`). A signed helper runs only under a parent signed by the same team
  (`team_of_pid`), so a copy taken out of the .app does not run from a shell; a build from source
  keeps the Electron-parent rule (the bench relies on it; Electron itself can capture anyway). Off in test
  runs unless `COVE_E2E_STREAM=1`; `COVE_STREAM=0` turns it off. Without the helper everything
  captures as before. Real app: `STREAM_REAL=1 npx playwright test e2e/computer-stream-real.spec.ts` (quiet run,
  `COVE_E2E_STREAM=1` + `COVE_E2E_SHOW_DOT=1`, a stand-in password manager `.app` from
  `e2e/fixtures/fake-secret.m`, the test hook `installStreamTestHook`; pictures in
  `.superagent/skydive/real`). A locked Mac makes every look refuse: that is the guard. Bench: `BENCH_ALLOW_SCREEN=1 node scripts/computer-stream-bench.mjs`
  (2026-12-16 after the safety review's fixes, M-series 1728x1117: step 285-412 ms vs 533-733
  before, look 19-26 ms, helper CPU 0.1 %). Approach after Freefall's Capture.swift / FrameGate.swift (MIT).
- What is still open from the 2026-10-10 safety review is on the board
  ("Computer use: close what the safety review found…").
- `prompts.ts` learns whether it is on through `setComputerUseProbe`, not an
  import, so building a prompt does not drag in Electron.
- **From behind** (the `app` argument of `computer_read_ui`, `_press`, `_fill`,
  `_menu`, `_wait_for`; `computer_window_screenshot`; `computer_open_mac_app`
  with `background`): the helper's `--pid` acts through accessibility on that
  app's window, in front or not, with no pointer, no keys and nothing brought
  forward, so the user keeps the Mac. `behindApp` resolves the name to a bundle
  id and the running pid (`lsappinfo`); `mayWorkBehind` re-checks consent,
  out-of-bounds and the pid on every call; the tools ask per app (`mayWorkIn`),
  for risky controls and step by step as in front. The picture is that window
  alone (`winof`, then the window capture), never the screen. An app that
  activates itself on a press gets the user's app put back in front.
- Its e2e (`computer-behind.spec.ts`) runs in a quiet run through
  `COVE_E2E_BEHIND=1` (unpackaged only, stripped by `harden.ts`), against a test
  `.app` of its own kept behind every window. Do not compare the front app or
  the pointer with before: the person at the Mac uses it during the run; check
  that the test app never came forward instead.

## Saved logins (2026-12-07, "secure credentials store that superagent can use to sign in, like Muse")

Settings → Logins and the agent's `logins_list` / `sign_in` tools (`main/logins.ts` tools, IPC and the
"Save this login?" offer; `main/login-vault.ts` the store; `main/login-fill.ts` the fill engine;
`shared/logins.ts` origins, scope, redaction, words; `main/totp.ts`). The agent never sees a secret:
Superagent fills the page itself and answers only "Signed in" or why not.

- **Storage**: one sealed file `<userData>/logins.vault` (safeStorage, whose key is the Keychain item
  "Superagent Safe Storage"; a test run uses an AES-GCM key file in its temp userData). Everything is
  inside it, sites and grants too, so an agent's shell cannot forge a grant in cove.db. A file that will
  not open grants nothing and is kept aside (`.unreadable-<ts>`). Never in cove.db, logs, transcripts,
  memory, the relay or the phone. The window only ever gets `LoginMeta` (no password, no 2FA key).
- **Where it fills**: exact origin (https; http only for loopback), the top document only (never a
  frame), a form posting to the same origins (a GET form or a button `formaction` elsewhere is refused),
  not a form with two password fields (sign-up / change password) or other filled text fields
  (settings, "confirm to delete"), not with a visible captcha. Steps: user name, password, 2FA code (up to 4).
- **The person's go**: first use per login per project asks in the chat (`requestLoginApproval`, kind
  'login', Mac-only like computer use: Deny / Allow once / Always for this project). "Always" is bound to
  that sign-in PAGE (`allowedPages`, origin + path); another page of the site asks again with its path on
  the card. A routine cannot ask. Every use leaves an audit line in the chat.
- **The seal** (automation.ts `sealPane`): while filling, every browser tool on that chat's pane and its
  tabs is refused (checked again on every driver call), console/network entries recorded meanwhile are
  dropped, unload is always allowed, and EVERY `computer_*` tool holds (`holdWhileSigningIn` in
  computer-tools.ts, `anySealed`). Refused while DevTools are open (pane or the person's browser).
- **Before and after**: the page is loaded fresh before typing (timeOrigin must change; no #fragment),
  popups it opened are closed (opener chain), text goes in through CDP `Input.insertText` (never in
  script source). Afterwards inputs holding a secret are emptied (by SHA-256), storage keys holding it
  removed, a page still on the document the secret was typed into is loaded fresh (success or failure),
  and the site's HTTP cache is cleared (now and 4 s later). Every MCP tool's text and errors go through
  `scrubForAgent` (`scrubOutputs` in mcp.ts): saved secrets in raw, URL/form-encoded, JSON and base64
  forms, and 2FA codes typed in the last 90 s.
- **Save offer**: the pane preload sees a trusted submit with a password in the top frame
  (`logins:capture`), never while an agent acts or the pane is sealed; offered in that chat for 10 min.
- Prompt: agents call `logins_list` then `sign_in`, never ask for a password in chat or write one to a
  file (no credentials.md); passkeys, captchas, texted codes and payment details go to browser_ask_user.
- **Only the chat's own agent process** (`peer-pid.ts`): the tool address and its token sit in config
  files an agent's shell can read, so `sign_in` also checks who opened the connection: `lsof` on the
  client port must name exactly a pid of `agentPidsOf(chat)` (handed in by index.ts,
  `setAgentPidsProbe`). A curl from the agent's own shell, another project's agent, or a child process
  is refused. Checked with a real Claude Code (its MCP requests come from the claude process itself).
  Routines get no login tools. A test run names its stand-in caller with `__loginTestCaller`
  (unpackaged + COVE_USER_DATA only).
- **Rollback** (`GenStore` in login-vault.ts): every save counts up a generation kept in the Keychain
  item "Superagent Logins Guard" through `native/keychain.node` (Node-API, loaded in the app's own
  process, so the item's access list names Superagent; packaged as `keychain.node`). The value is
  sealed with the vault's key, so a shell can delete it (it can, silently) but not write a valid lower
  one. A vault older than the count, or a count gone while the vault was saved before: logins kept,
  every "Always" dropped, Settings says so (`logins-rolled-back`). No Keychain module: "Always" is
  never used (`logins-unguarded`, every use asks). A test run keeps the count in `logins.test-gen`.
- **On disk** (`login-disk.ts`): while filling, storage keys holding the password are removed every
  200 ms (`pollMs`); Chromium commits storage to disk seconds later, so normally nothing gets there.
  8 s after each sign-in (COVE_E2E_DISK_MS in tests) the site-storage folders (Local/Session Storage,
  IndexedDB, Service Worker… of the pane's partition or the person's browser profile) are read for
  the password in every form; a find marks the login (`onDisk`, "Change this password" in Settings)
  and leaves a ⚠ line in the chat. LevelDB keeps old bytes until Chromium compacts, and no API removes
  them, so a copy that got there is reported, not wiped.
- **Phone**: a login ask reaches it as a notice ("Sign-in approval: answer on your Mac", no buttons) and
  a push with that title; `approval.answer` and `resolveGate` refuse any phone answer (`gateIsLogin`).
- **DevTools in the person's browser**: `devtoolsIn` (external-browser.ts) on `Target.getTargets`;
  checked on real Brave (DEVTOOLS_REAL=1 `devtools-detect.test.ts`).
- Tests: `shared/logins.test.ts`, `main/login-vault.test.ts` (rollback), `main/login-fill.test.ts`, `main/totp.test.ts`,
  `main/peer-pid.test.ts` (real curl vs this process), `main/login-disk.test.ts`, `main/devtools-detect.test.ts`,
  `approval-routing.test.ts` + `companion/push.test.ts` (phone),
  `computer-tools.test.ts` (held while sealed); e2e `e2e/logins.spec.ts` (local test site: every refusal,
  a sign-in while the agent hammers every tool, popup, SPA, beforeunload, DevTools, page-bound grant,
  hand sign-in offer, then a grep of userData and the app's output for every secret in every form;
  SHOTS=<dir>); real data `e2e/logins-real.spec.ts` (COVE_PERF_DATA, LOGINS_SHOTS, LOGINS_PROJECT).

## Remote control (the phone as this Mac's screen, trackpad and keyboard)

`src/main/remote-control/` (`control.ts` the rules, `input.ts` validation,
`stream.ts` frames, `banner.ts` the Mac's own windows, `index.ts` the wiring),
`src/shared/remote-control.ts` (keys, points, counters). Protocol in
`shared/companion-protocol.ts` (`remote.*`, the `remote` and `screen` frames,
`WireMachine.remoteControl`). Off unless switched on in Settings → Phone.

- **Consent model.** Every session is allowed at the Mac, by someone at the Mac:
  (1) the phone sends `remote.request` (its own Face ID comes first, on the
  phone, and is only an extra gate); (2) a native dialog at the Mac, "Allow
  <phone> to control this Mac?", Don't allow by default, one Allow per display
  when there are several (that click also chooses the display shared); (3) a
  second native dialog shows a six-digit code and the phone types it
  (`remote.code`); three wrong tries burn the request. `askAllow` is a
  dependency answered only by the dialog: no RPC reaches it, and a `remote.code`
  sent before the Mac allowed it neither advances nor counts. A request that
  sits for two minutes expires. Per paired device (`deviceId`, not shared): three
  turned-down requests in ten minutes lock that phone out for ten, it waits five
  seconds between asks, and it gets six dialogs an hour, a request cancelled by
  hanging up included (otherwise a hostile phone could pop a focus-stealing
  dialog every five seconds). All phones together get twelve dialogs an hour (accepted trade-off: a hostile
  paired phone gets its per-device share, and a second compromised pairing could
  use all twelve and deny the user's own phone for an hour; the counts reset when
  the app restarts). The session and the code belong to the connection
  and the device behind it. The Allow dialog and the Settings paragraph are built from the same
  words (`shared/remote-control-words.ts`) so they cannot drift, and promise no more than
  the guard delivers, and says what is plainly reachable: Mail and Messages
  (including one-time codes, and sending as you), Finder and every file, AirDrop
  and Share, sites already signed in in a browser (it acts in your accounts
  without seeing a password), System Settings changes that need no authentication
  (Login Items), restarting the Mac, up to 2 hours, ended after 10 idle minutes,
  and that a Touch ID or password prompt approved by habit gives the phone what it
  asked for. It also says the picture pauses only for apps the guard recognises,
  not for a browser's own password reveal, password-manager extension popups or
  autofill (the phone can simply press Sign in). It shows the phone's name only after "Paired phone:", cleaned of
  control, format (bidi, zero width) and separator characters.
- **While it runs:** the red always-on-top banner (no script, only a Stop link;
  no banner or no ⌥Esc, no session), ⌥Esc (shared with computer use through
  `addStopListener`/`holdStopKeyFor`), and it ends when the phone goes (closed
  connection or 45 s of silence), after 10 idle minutes (only input that was
  done counts), after 2 hours, on sleep or lock, when the setting goes off, when
  the display goes, when the banner is lost, or when capture stops working.
  After any end the next session starts from step 1.
- **What a phone can reach, honestly (the words the product uses, and no wall-like
  claim).** For the whole session it can see the shared screen and use the mouse
  and keyboard as the user, in any app that is not a password manager, a macOS
  system prompt or Superagent itself; it can quit apps. Superagent limits that
  with a list, not a wall: the front app, the app under the pointer, every window
  on the display and the keyboard focus are checked on every action (`guard`
  calls `scene()` itself, so it never depends on the stream having looked or on
  the phone asking for pictures); a failed look at what is under a point refuses
  (`appAt` throws, it never falls back to the front app); the stream pauses for a
  secret and covers Superagent's windows, notification banners and, unless
  allowed, shells; a paste is refused while the pasteboard is marked by a
  password manager (`clipboardConcealed`: `clipboard.has` on ConcealedType,
  TransientType and two vendor types; `availableFormats()` lists only MIME names on
  macOS and is no use), by ⌘V and variants and Control-V / Control-Shift-V (virtual machines, remote
  desktops), and, while it is marked, by right-clicks
  and any press in the menu bar (Edit → Paste); the Apple menu (a fixed 50x40
  region at each display's top left, not detected; the menu-bar band for a marked
  clipboard is `Math.max(MENU_BAR_BAND, the display's menu bar depth)`, with
  `MENU_BAR_BAND` 50: the depth is 0 with a hidden menu bar, about 37 on a notched
  MacBook and 43-44 on one set to More Space; the display is read again on every
  action) and the Dock's menu are not
  pressed, and the keys that reach them are refused too (`remoteKey`: Control with
  F1-F8 which focus the menu bar and the Dock, Control-Option which is VoiceOver's,
  ⌘F5 and ⌥F5, ⇧⌘/ the Help search that runs menu items). The system prompts are matched by bundle id
  (UserNotificationCenter, CoreServicesUIAgent, universalAccessAuthWarn,
  ScreenCaptureApprovals, SecurityAgent, AuthorizationHost, Passwords, Keychain)
  (also NetAuthAgent, Keychain Circle Notification, WiFiAgent, AuthKit UI, the TCC
  AuthorizationPromptService and CoreLocationAgent, each read from its Info.plist
  under /System/Library; SystemUIServer, the menu bar's host, is deliberately not on
  it), and by owner name, since the helper reports the outermost `.app` of a window;
  `layout()` reads a window exactly as `appAt` does (`ownerApp`), so a prompt from a
  process outside any `.app` (coreautha) is known by its name. Any window of
  someone else's on layer 1000 or higher (screen saver, shielding; not Superagent's
  banner, not the notification host, not the Dock) pauses input and the stream
  whatever it is (`REMOTE_HIGH_LAYER`; popup menus 101, help tags 200 and a drag in
  progress 500 stay below it so menus remain usable), and the helper's `at` now
  reports every layer from 100 up instead of dropping them.
  A terminal is the way round all of it (Spotlight, type "Terminal", Return, then
  `security dump-keychain`, a LaunchAgent, `kill`, `osascript`), so shell-class
  apps (`shellApp` in `shared/computer-use.ts`, the same lists computer use's
  `appCaution` warns of; Xcode is not on it) are refused unless "Allow terminals
  and scripting apps" is on. That is the second switch: off at every start (never
  stored or read back, a test guards it), on only through the confirmed
  `remote:set-shells` IPC, and off whenever remote control goes off. **It does
  not close the route:** command execution stays reachable through a browser's
  developer tools in a signed-in session, files that run later (shell startup
  files, LaunchAgents, login items), Finder "Open", Services and Quick Actions,
  third-party terminals, database consoles and REPLs, SSH and screen-sharing
  clients, Docker, Xcode. The Allow dialog and Settings say so in those words.
  `checkApp` is the one place that says which apps are in bounds; an optional
  "only these apps" mode (an allowlist the user fills) would be one more rule
  there and in `scene`/the cover predicate. It is a product decision and is not
  built.
- **The switches.** `remote:set-enabled` and `remote:set-shells` accept only the
  top frame of the main window (`trustedSender`, never the dot, never a
  sub-frame) and ask in a native dialog at the Mac, Cancel the default
  (`mayFlip`); turning off asks nothing. Pairing and removing a phone
  (`companion:pair-decide`, `companion:revoke`) take the same sender check
  (`onlyTrusted`), as do `companion:pair-start` (the pairing payload and code) and
  `companion:set-relay`; all of them are registered in `guarded-ipc.ts`, where a
  test with a fake `ipcMain` checks every channel rejects an untrusted sender. The main switch persists across restarts
  (Settings says so); the shells switch does not. Every `remote.*` method needs
  `hello` (with the device token) to have completed on the connection, not only
  the key probe (`helloDone` in session.ts).
- **The banner** is on every display (`createBanner`), below the menu bar, and a
  session ends if any of them is lost. Fast user switching
  (`user-did-resign-active`) ends a session, as lock and sleep do; display sleep
  alone does not (the screen saver and the login window pause the stream).
  Ending after a helper run was cut short lets go of both buttons at the pointer.
  It does not release a modifier key left down by a kill between key-down and
  key-up (the helper has no such action and it was not added); the window is
  about 18 ms. **Dock icon trade-off:** `setVisibleOnAllWorkspaces(true,
  {visibleOnFullScreen: true})` makes Electron transform the process so the banner
  can float over full-screen apps and every Space, and that hides Superagent's Dock
  icon for as long as the banner exists (measured on Electron 39: icon hidden when
  the banner is created, still hidden after it is destroyed, back after
  `app.dock.show()`, which `hide()` calls, except in a quiet test run, where
  quiet.ts hides the Dock on purpose). When the dot exists, `hide()` re-applies the
  dot's own `setVisibleOnAllWorkspaces` instead (`refloatDot`): the dot's call had
  already made the app accessory-style before the session, so that is the state to
  go back to, and the dot keeps floating over full-screen apps. The banner being
  seen is the safety property; the icon is cosmetic. Do not pass
  `skipTransformProcessType`: it keeps the icon and very likely loses the banner
  over full-screen apps. The banner must be in the on-screen window list on the
  shared display (`bannerHidden`: a Superagent window on layer 1000 or higher
  overlapping it), checked on every action and every look after 500 ms of grace
  (`BANNER_GRACE_MS`), or the session ends; that catches full-screen Split View,
  notch-aware full-screen windows and a banner on another display only. The check
  ends only the session it looked at. Whether the banner really shows
  over a real full-screen app cannot be verified without a real Mac: check it by
  hand.
  Not verified on a real Mac (the e2e uses a flag for the banner): that
  `type: 'panel'` is not hidden when Superagent loses focus, that it stays above
  full-screen apps, that `ok()` goes false after the app is hidden with ⌘H (it
  should, which ends the session: safe), and that it clears the notch. Check them
  by hand before release.
- **A key cannot race a change of app.** After a click, or a key with Command,
  Control, Option or Fn, the next action waits for the app in front to be read
  twice the same (`settle` in control.ts, 150 ms apart after 250 ms; 1.2 s first
  after Return or a click while a launcher (Spotlight, Raycast, Alfred, Launchpad)
  has a window on screen, which is looked for in the layout because Spotlight
  may not be reported as the app in front; a click on the Dock; a double click;
  or ⌘O: the app they open arrives late). If it will not hold still, keys that switch apps
  and Return are refused (`settling`) until it does. Superagent's menu
  accelerators are not added to the refused shortcuts: that would take ⌘W, ⌘N,
  ⌘R, ⌘K, ⌘, away from every app, and with the settle a key never reaches
  Superagent anyway.
- **Never:** `guard()` in control.ts checks each action against the Mac as it is
  then (app in front, app under the pointer, Superagent's own windows and
  keyboard focus, shell apps, the keep-out list and `offLimitsApp`), and refuses
  keys that open Force Quit, log out, stop it, or are Superagent's own global
  shortcuts (`remoteKey`). The native dialogs (Allow, the code, quit anyway) are
  modal panels, not BrowserWindows: the helper's `at` reports every window of
  Superagent's except the dot as Superagent's (`own_skipped` in the helper's C
  source, tested through its `ownskip` action), so a click on a dialog's button
  is refused, here and in computer use. The rate limit is charged per process
  started (front 2, point 1, helper 1, per piece of text) with a separate cap on
  typed characters; the helper's own error text never goes to the phone or the
  log (`runHelper`). Remote runs of the helper are tracked apart, so ending a
  session does not cut short a computer-use agent's drag (⌥Esc still cuts both).
  `COVE_E2E_QUIET` is honoured only when not packaged (`quietRun`), as are the
  other test-only variables (`harden.ts` strips them in a packaged build). The stream is covered (`coverOthers`) wherever Superagent has a
  window, and paused, with no picture sent, while a password manager, Keychain,
  the lock screen or an app on the keep-out list is in front or anywhere on the
  shared display; a picture taken just before one appeared is thrown away.
- `computer.enabled` style: the switch is read once and held in memory
  (`remote.enabled`, sealed like the computer settings), changed only by
  `remote:set-enabled` IPC from a window of the app.
- Tests: `control.test.ts` (state machine and every safeguard, with fakes and a
  fake clock; a section per finding of the 2026-11-01 security review),
  `remote-helper.test.ts` (runs and kills, fake child process), `input.test.ts`, `stream.test.ts`, `shared/remote-control.test.ts`,
  `e2e/phone-remote-control.spec.ts` (fake phone over a real relay). A test run
  (`COVE_USER_DATA`) swaps the helper for a recorder, the screen for a drawing
  and the dialogs for ones the test answers (`inertDeps`): never real events.
  `cuse --dry` covers the helper's new fast actions (`jump tap down up dragto
  wheel`). `scripts/remote-stream-bench.mjs` measures the stream on app
  screenshots.

## Pictures in replies are kept (2026-12-03)

A reply holds only a picture's path. `keepReplyImages` (files.ts) copies every picture a reply names
the moment `companion/log.ts` records it, into `<userData>/attachments/shown/` (`shown-images.ts`):
a JPEG at most 1600 px wide, with a `.src` note of its path. `files:thumbnail`, the phone's
`files.read` (`phoneFilePath`) and `conductor.image` use the copy once the file has gone (worktree
cleanup, an agent's own cleanup, /tmp). The size cap only removes copies whose file still exists.
Neither file nor copy: `files:thumbnail` answers `{ missing: true }` and the chat shows "Picture no
longer on disk". The brief (`SCRATCH_PROMPT`) tells agents to keep reported screenshots in
`.superagent/`. Real data: `e2e/reply-pictures-survive-real.spec.ts` (COVE_PERF_DATA, REPLY_SHOTS,
REPLY_PROJECT).

## The mini browser of an opened agent (2026-12-07)

"maybe we can also show mini browser version floating when agent is browsing?" An agent opened in the
Conductor never shows its page (the docked chat has no panes), so while its agent browses, a small live
picture floats at the bottom right of its chat, above the message box (`components/MiniBrowser.tsx`,
`mini-browser.css`, rules in `shared/mini-browser.ts`). Mounted by EasyChat inside `.easy-transcript`
only when docked (`inDock`).

- **Browsing** = the agent's latest browser call: `browser:activity` (automation.ts `signalActivity`,
  built-in pane and the person's own browser alike) → store `browsingAt[chat]` (at most once a second).
  It counts for 60 s after the last call while the turn runs or a permission waits (the web-content
  guard pauses right after a page was read), 6 s once it ended; then it fades out (400 ms).
- **The picture**: `browser:peek` (automation.ts `peek`): URL, title and a JPEG of the visible page drawn
  at the thumbnail's size by the page's own renderer (CDP `Page.captureScreenshot` with clip scale), so
  main never decodes a full frame. Never creates a pane or a tab. A hidden pane is parked with
  `holdCompositing` (lets go 4 s after the last picture). Pictures only while the window is visible AND
  focused (an attached view can bring the app forward); out of front only the address and title.
  `COVE_E2E_PEEK=1` (unpackaged only) takes pictures in a quiet run. Every 1.5 s while the agent touched
  the page in the last 8 s, 5 s otherwise, nothing while folded or the window is hidden.
- The chat keeps room under its newest message (`--mb-room`, the mini's measured height); under 480px of
  chat the mini is 184px wide. The – folds it to a pill, kept per agent (localStorage
  `cove.miniBrowser.folded`).
- **A click shows the page big** (2026-12-14, "it should not go to the single agent view, it should
  just open big browser" + "modal mode of the agent and browser"): never the agent's full chat. The
  store's `dockBig` (= the docked chat; cleared with the dock) turns the SAME docked desk into a modal
  over the whole window (ChatDesk `big`, `dock-big.css`: fixed, below the traffic lights, its page left via
  the normal `BrowserTabs` / `ExternalBrowserPane`, the same mounted EasyChat right at
  `clamp(380px, 34%, 520px)`, a header with the title and ✕), never a second chat. WorkspaceView
  draws the backdrop and owns Esc (capture; not while a menu/lightbox is open or the box has text);
  ✕ and a click on the backdrop close it too. Native views: Main's own page or simulator get
  `visible=false` while it shows (`underBig`), the pane's own "close preview" ✕ is hidden (it would
  close Main's), SessionInspector's live slot-follow skips `.dock-big`, and the HTML overlay lock
  still covers the modal's page for a lightbox or menu. **The page fills its area** while big
  (`forceFill` on BrowserTabs/BrowserPane: viewport 'none' without touching the saved
  `viewport:<pane>`, so the agent's own mode, usually the "desktop" card, is back on close; a mode
  picked inside the modal wins). **Esc from the page**: a native view keeps its keys from the app, so
  WorkspaceView tells main which pane is big (`browser:big`) and the page's `before-input-event`
  (browser.ts) turns a plain Esc into `browser:big-esc`, which closes the modal. **A compact top bar** (2026-12-14, "the url bar should dominate right?"):
  in the modal the header is 32px, the tab row and toolbar slim (24px icon buttons, 20px screen-size
  buttons, the zoom as small text), so the chrome above the page is 91px (was 113) and the address takes
  over half the toolbar (62% at 1440); under 720px of toolbar (`narrow` in BrowserPane) the screen-size
  switch and zoom give way to it, all in `dock-big.css`. The mini hides
  while its page is big. Real data: `e2e/mini-browser-real.spec.ts` (one page view, inside the
  modal's `.browser-host` and filling it, left of the chat, at 1440/1100/900; the same transcript
  element before and after; Esc / ✕ / backdrop back, Esc on the page (its before-input-event; a
  `sendInputEvent` key skips that event); the saved viewport unchanged; fold still works;
  `*.layers.json` → `scripts/_compose-layers.py`, the page drawn by CDP `Page.captureScreenshot`,
  since a hidden test window's `capturePage` of a view is blank). In a quiet run main's focus guard
  keeps pages out of the unfocused window while an agent browses, so the spec measures the page
  after the stand-in's turn.
- **The header icon opens the agent as the same modal** (2026-12-15, "when i click open, it should open modal as well so i can go back to conductor easily"): SessionInspector's icon ("Open big", no longer the full chat) calls `setDockBig(chatId, hasPage)`; `dockBigPage` says whether the page sits beside the chat (the agent has a `browsingAt` or a saved `paneUrl`) or the chat is alone (`.chat-only`: centred, ~920px). The modal header has a Full screen button (`dock-big-full`) that does what the icon used to: closes the modal and `selectChat`. ⌘⇧O (`cove:agent-full`) still opens the full chat directly. Real data: `e2e/agent-open-modal-real.spec.ts` (COVE_PERF_DATA, AGENT_MODAL_SHOTS, AGENT_MODAL_PROJECT).
- **The card**: `BrowsingHint`: "🌐 Browsing" at the start of row 2's live line on an open card (the hover
  toolbar covers row 1's end), a globe beside the title on a slim row and in the compact column.
- Cost (real data, 17 agents, a page every 4 s): the app's processes 0–6 % of a core more with the
  mini shown than folded (main ~1.5 %, renderers 1–2 %, GPU 1–3 %), nothing when folded or not browsing.
- **Live signal** (2026-12-11, "show that it is browsing"): while the turn runs and a call was in the last 8 s (`isActingNow`), a pill over the picture's bottom left with a pulsing green dot and what the agent does (`browseAction` of its newest tool call: "Clicking…", "Reading the page…"), the picture's border turns green; gone when it stops. e2e `MINI_SIGNAL_ONLY=1` (active + idle shots).
- The phone does not mirror it yet (on the board).
- **The opened agent fits its column** (2026-12-07, "why does the browser cut?"): Main's dragged width
  (`chatPx`) was capped by CSS at `100% - 360px` (the list's room), but an opened agent keeps
  `openPaneMin` (~482px), so at 1440 with the person's 337px sidebar the pane and the mini ran ~100px
  past the window. While an agent is open ChatDesk caps Main at `100% - openPaneMin` (never under
  CHAT_MIN; `mainAside` below that); the dragged width comes back when the agent closes. The mini is
  also capped to its chat (`max-width: calc(100% - 28px)`). The real-data spec's `fits` checks the
  pane inside the window and the mini inside its chat at every width (MINI_WIDTHS, MINI_EXPECT_FIT=0
  to record an old build).
- Tests `shared/mini-browser.test.ts`; real data `e2e/mini-browser-real.spec.ts` (COVE_PERF_DATA cloned,
  MINI_SHOTS, MINI_PROJECT; a stand-in agent calls the real browser tools over MCP; MINI_LIVE=1 runs a
  real Claude for the picked agent only, everything else stays a stand-in so the copy's agents never
  wake real processes in real folders; COVE_APP_OUT + MINI_LAYOUT_ONLY=1 measures an older build).

## The message box's button tooltips (2026-12-07)

"hover over this should show the hot key". `renderer/src/lib/key-tip.ts` (one listener, installed in App)
draws a tooltip for any element with `data-keytip` (name), `data-keytip-keys` (`|` between two ways)
and `data-keytip-hint`: after 500 ms, on <body> with a fixed position, above the button (below when
there is no room), kept inside the window, hidden on a press until the pointer leaves (hold to dictate
/ send). EasyChat's composer uses it for every composer (a chat, the Conductor, an opened agent):
Save for later ⌘S, Attach (no key), Dictate ⌥Space, Send ↩ (mid-turn: Send now, ⌘↩ stops and sends),
Stop ⌘. and Esc (⌘. only in the Conductor's box or an opened agent, where Esc means back). Only keys
the code binds; change the tip when a binding changes. Its `title`s are gone so the native tooltip
does not double it. Tests `lib/key-tip.test.ts`; real data `e2e/composer-keytips-real.spec.ts`
(COVE_PERF_DATA, KEYTIP_SHOTS, KEYTIP_PROJECT).

## A project's name and icon (2026-12-11, "why cant superagent do it")

A Conductor told the person it had "no tool" to rename a project or change its badge. Now one path does it for
everyone: `main/project-look.ts` (`changeProjectLook` / `undoProjectLook`, no Electron, unit-tested), the rules and
words in `shared/project-look.ts`, Electron wiring in `main/project-look-ipc.ts` (`setProjectLook`, `announceLook`).

- **Display only.** `workspaces.name` and kv `icon:<id>`; the folder on disk and git are never touched. A name `null`
  goes back to the folder's (`folderName(path)`), an icon `null` back to the detected one. The look before each
  change is kept in kv `projectLook.prev:<id>` for a one-step Undo (Undo again redoes). `icon:` and `projectLook.`
  are main-owned (`shared/kv-owned.ts`).
- **By hand**: the project row's right-click and hover ⋯ (`.sidebar-item-more`), the Conductor card's menu and the
  Conductor header menu → **Name and Icon…** → `ProjectLookSheet.tsx` (+ `project-look.css`): name, "Use the folder's
  name", icon as Picture (Choose… or drop a png/jpg/svg/gif/webp/heic/icns; the window draws it to a ≤256px PNG,
  main's `imageFileToPng` for what it cannot), Emoji or Letters on a colour (`drawBadgePng`), or Folder's own; Undo
  last change. Double-click rename and the phone's `workspace.rename` go through the same path.
- **Agents**: `app_rename_project`, `app_set_project_icon` (image path | emoji | letters + color | reset),
  `app_undo_project_look` in `app-tools.ts`, for every chat including Main. Main has no canvas, so an emoji or letters
  badge is drawn by a window running `drawBadgePng`'s own source (`renderBadge`). A tool change puts one quiet line in
  the calling chat ("Renamed supercrew to opencrew"). APP_PROMPT and `JUDGEMENT_PROMPT` say to do it, never to send
  the person to the sidebar, never "no tool".
- **Everywhere at once**: `project:look-changed` → `projectLookChanged` (hooks/useProjectIcon.ts) updates every tile
  (a reset forgets the kept icon and reads the folder again); the Conductor card reads the name from the tree. The
  phone: each workspace carries `iconRev` (`listTree`, a short hash of the override) and the Mac pushes a `tree` frame
  (`pushTree`); iOS keys `ProjectIconCache` on `iconRev` (`ProjectLookTests`). Older phones ignore the frame and
  catch up at their next connect.
- Tests: `shared/project-look.test.ts`, `main/project-look.test.ts`; real data `e2e/project-look-real.spec.ts`
  (COVE_PERF_DATA = a clone, LOOK_PROJECT=supercrew, LOOK_SHOTS: the tools over MCP from Main's chat, the sheet:
  letters, a dropped picture, Undo, back to the folder's own; light and dark).

## The phone link (companion)

`src/main/companion/` (relay client, one `ClientConn` per phone, `log.ts` events), iOS `Connection.swift`.

- **A link of ours replaced under a phone** (2026-12-01, "sometimes the iPhone doesn't connect"): sleep,
  a network change and `kick()` on wake / unlock redial the relay while it may still hold our old link;
  the relay keeps the phones and announces them (`open`) right after our `ok`. They pinned the old
  link's salt and drop every frame of the new one, so they sat on "Live" with nothing answered for up
  to a minute, while what they sent still ran here. Now: opens within `RESUMED_WINDOW_MS` (300 ms) of
  `ok` are `resumed`; one that speaks with anything but `hello` is closed at once, one silent for
  3 s too (index.ts), so the phone reconnects (old builds too). A fresh phone may send its presence
  `req` before `hello`: only resumed ones get the rule. The phone also reconnects at once on a sealed
  frame it cannot open while connected (iOS `framesFromAnotherLinkOfTheMacReconnectAtOnce`).
- One device row whose key will not open no longer blocks every phone (`allDeviceKeys` skips it), and
  a throw while handling a frame closes that connection instead of leaving the phone waiting.
- `<userData>/companion.log`: relay up/down and why, wake/unlock redials, phones attached, welcomed,
  refused, asked to reconnect, left. Never a token, secret or message.
- Tests: `companion/e2e.test.ts` (a stand-in Mac takes the link, ours takes it back), `devices.test.ts`.
  Real phone by hand: `e2e/phone-relink-real.spec.ts` (COVE_PERF_DATA, RELINK_DIR; a local relay and
  a proxy that keeps the Mac's old socket open as a sleeping Mac leaves it; commands wake / restart /
  cut / quit in RELINK_DIR/cmd; pair the simulator with RELINK_DIR/link.txt via `simctl pbcopy`).
- A test instance (COVE_USER_DATA) never shuts simulators down on quit: on a copy of the real stores
  it carried the live agents' simulator owners and turned their devices off (`shutDownSimulatorsOnQuit`).

## Accounts and connectors

`src/main/accounts.ts` (accounts, the default per agent, the pick rule),
`src/main/connectors.ts` (claude.ai connectors), `src/main/agent-signin.ts`
(every sign-in, in a window of ours).

- An extra Claude account is a full `claude auth login` in its own
  CLAUDE_CONFIG_DIR (kind `config`); a `claude setup-token` token (kind
  `token`) is the fallback and is inference-only: no claude.ai connectors, no
  Claude in Chrome. Read from 2.1.314: with CLAUDE_CONFIG_DIR the login is in
  the Keychain item `Claude Code-credentials-<first 8 hex of sha256(dir)>`
  (account $USER; `.credentials.json` in the dir as fallback) and the global
  config is `<dir>/.claude.json`. The dir links back to ~/.claude except
  `CLAUDE_NOT_SHARED`; MCP servers from ~/.claude.json are copied in.
- `withAccountEnv` drops CLAUDE_CODE_OAUTH_TOKEN whenever CLAUDE_CONFIG_DIR is
  set: the token would win over the folder's login.
- Each `config` account has its own persistent cookie jar; connecting a
  connector opens claude.ai's start-auth page there (claude.ai holds the
  connection, Claude Code does no local OAuth for these).
- **Usage limits** (`shared/account-limits.ts` pure rules, `accounts.ts`, `agent.ts`
  `carryOnAfterLimit`, `account-move.ts`). An account is out while its mark in `limits`
  or its own usage (a non-model window at 100% until its reset, `exhaustedUntil`) says
  so; a report naming only some windows keeps the others (it used to erase the mark).
  The limit line's reset ("resets Nov 30 at 9pm (Europe/Berlin)", "resets 9:20pm") is
  parsed (`resetFromText`). Where a chat goes: the preferred (default) account while it
  has room, else the most headroom (`bestAccount`); a chat moved there stays (accountForChat
  honours `moved`; it used to walk the order again and start on another full account).
  **Never asked** (2026-11-30): `limitMode()` is always 'auto' (no Ask in Settings or
  onboarding, no limit card in the chat, no "Continue on the best account" on the Conductor's
  cards); a chat pinned by hand moves too and its one-line note says so (`switchNote`). A
  preferred account under 5 % left gives way to one with 20+ points more room (`bestAccount`).
  **Resumes where it stopped**: the same conversation (`--resume`, same agent) gets the short
  `LIMIT_CARRY_ON` (`limitCarryOn` in shared/account-limits; a message that came in mid-turn
  rides along), never the whole brief again; another agent or a message that never reached the
  CLI gets the message itself. Sent once: by main for chats no window shows (quiet notice,
  `source: 'superagent'`), by the window with `notice.carryOn` otherwise. An old process exiting
  after the swap must not clear the new run's working flag (`replacedBy` in companion/log.ts):
  it made #181-#183 read "Not finished" with the limit prompt while they worked on the other
  account. A message to a session whose account is out moves first
  (`limit-before-send`). Every account out: one `⏸` line, a timer to the earliest reset
  (`scheduleResume`), never a loop. Conductor: an agent runs on its Main chat's account while that
  has room (`followedAccount` in accountForChat, through `setFollowProbe` from conductor-tools;
  it beats the agent's own pick); when Main moves, idle agents restart on it and busy ones at
  their turn end (`followMain`, `followAccount` in agent.ts, one quiet `↻ Switched to … with the
  Conductor` line). There is no per-agent account control in the UI any more (removed
  2026-11-29); `conductor_set_account` (agent + account or "best", `all_limited`) stays for
  Main (never to ask the person; the prompt's "Usage limits are yours to handle" rule tells Main to
  call it with "best" for an agent still sitting on a limit message). Stopped or held: it moves now
  and sends the carry-on. Mid-run: never cut, the turn finishes and the agent restarts on the new
  account right after (`moveAfterTurn`, `moveAtTurnEnd` in agent.ts). Its pick beats following
  Main until Main itself moves (`announceMainMoved` drops the workers' picks). A card never names the account (the Conductor picks and
  switches it; 2026-11-30, the phone's "admin@" chip went too): it says only "Out of usage until
  <reset>" when every account is out, and that keeps its slim row open, and a 10 s keeper check after a
  worker ends on the line (`checkMovedOffLimit`) moves it if the switch missed it and counts as a
  keep-going nudge.
  e2e: `limit-switch.spec.ts` (stand-in claude per account: weekly / 5h / full / ok).
- **Extra usage (credits) and API keys** (2026-12-18, "the app should be able to use the model when in using credit and
  also should support api key"). `Usage.credits` (main/usage.ts `creditsFrom`): true when Claude says extra usage is on
  with credit left (`rate_limit_info.isUsingOverage` / `overageStatus` allowed(_warning), header
  `anthropic-ratelimit-unified-overage-status` / `-overage-in-use`, `/api/oauth/usage` `extra_usage.is_enabled` below its
  cap), false when rejected / off, kept from the last report when a report says nothing. With credits on `exhaustedUntil`
  ignores full windows, `limitFromEvent` ignores a rejection the credits carry on, and `recordUsage` drops a stale mark
  (never a `blocked` one). The person's own message (no `source`, `via` or `silent`) to an account held as out, with no
  other account to move to, is sent anyway (`limit-try-anyway` in agents.log); a refusal comes back as the usual limit.
  An `sk-ant-api…` key pasted where a setup-token goes is kind `apikey` (`ANTHROPIC_API_KEY`; `withAccountEnv` drops
  `ANTHROPIC_AUTH_TOKEN` / `CLAUDE_CODE_OAUTH_TOKEN` for it). Any non-oat `sk-ant-…` key is accepted (`sk-ant-usr-…` was
  refused in 2.1.27); `keyAuthFor` asks GET /v1/models once at add time, x-api-key then bearer (`keyAuth: 'bearer'` runs on
  ANTHROPIC_AUTH_TOKEN). **A hand pick beats the usage numbers** (`accountForChat`: only a CLI mark since the pick makes it
  give way; 2.1.27 snapped every pick back to the one account on credits), and the pre-send hold tries a hand-picked
  account (`pickedByHand`, `limitMarked` in agent.ts). Tests `main/accounts-credits.test.ts`.
- **A sign-in that expired** (2026-12-03: "Failed to authenticate: this login reached its time limit
  and cannot be renewed…", then "ended the turn without a response", then silence). `shared/auth-expired.ts`
  is the detector (`authFailureIn`, behind `authFailureFrom`: failed to authenticate, time limit / cannot be
  renewed, 401, expired / invalid OAuth token) and the words. A refused turn (`startAuthRecovery` in agent.ts,
  once per process; the window hears `accounts:auth` phase `checking` first and holds its error note back):
  (1) the same account again if its stored login works now (`credentialsWorkAgain`: renewed by another
  process or in Terminal; once per chat per 10 min), (2) another signed-in account (`moveAfterAuthFailure`),
  both resend like a limit; (3) else `main/auth-waits.ts` records the wait: the chat shows `SignInCard`
  ("<email>'s sign-in expired. Sign in again to continue." + Sign in → `accounts:sign-in` →
  `signInAccount`, per account kind), the agent's card is Needs you · sign in (`StateInput.signIn`,
  `ConductorSession.signIn`, `SignInAsk`), Main gets `authMainNotice`, the phone gets it as `ask` (answer
  "Sign in" via `conductor.send` / `asks.answer` opens the sign-in on the Mac, `phoneSignIn`), Settings says
  "Sign-in expired" with Sign in. Any success on the account (`markAuth(id, null)` → `onAuthRestored`) sends
  the waiting chats on once. The refusal is cleared by a turn that ends well, never by init. A new message
  from the person drops the wait. e2e `auth-expired.spec.ts` (SHOTS=<dir>; move / renew / sign in + resend);
  real data `auth-expired-real.spec.ts` (COVE_PERF_DATA on a fresh clone, AUTH_SHOTS, AUTH_PROJECT).
- Tests never touch the real ~/.claude or Keychain: a test instance's Keychain
  is a no-op (`liveUsage`), unit tests set HOME, and the e2e
  (`accounts-signin.spec.ts`) runs a stand-in `claude` through
  `COVE_E2E_CLAUDE_BIN` with its own HOME.

## Token savings without a quality cost (2026-12-18, "is there a way to optimise this? … without a performance trade off")

The audit is `.superagent/token-audit/REPORT.md` (section 3); the measurements are in `.superagent/token-savings/`. Built: items
1, 2, 4, 7, and 8 from round 2. Not built (they carry a quality or latency risk): 3 (cold-wake batching), 5 (earlier compaction), 6 (Main on Sonnet).

- **1. One model per warm cache** (`shared/model-fallback.ts`, `agent.ts`). A model switch re-writes the whole conversation into
  the other model's cache: real data, the first turn after a 5–60 min pause costs $0.18 on the same model and $1.09 on another.
  The Mains' 306 weekly switches came from restarts on another account, where Default is Opus on one and Sonnet on the other.
  (a) A chat on Default starts on the model its last run used while that cache is warm (`heldModel`: next start within
  `MODEL_HOLD_IDLE_MS` 60 min of its last turn, at most `MODEL_HOLD_MAX_MS` 3 h; replay 306 → 77). A picked model, or an app
  restart, ends it. (b) The CLI's own per-turn fallback (`system/model_fallback`) is held with the CLI's `set_model` control
  request (`AgentBackend.setModel`, checked on CLI 2.1.352: answered by a fresh `system/init`) for `FALLBACK_PIN_MS` 1 h, then
  set back between turns (`pinOver`, in `sendToAgent`). agents.log: `model-hold`, `model-pin`, `model-unpin`.
- **2. No heartbeat for an identical list** (`shared/conductor-watch.ts` `heartbeatSig` / `steadyWhy`, `conductor-watches.ts`).
  The 30 min / 1 h / 2 h / 4 h re-sends of an unchanged list are gone (a dead agent behind an unchanged list is supervision's,
  `shared/supervision.ts`, #243). The last heartbeat is kept in table `conductor_beats`, so neither a sleep (`woke()`, also a tick
  slowed past `wakeGapMs` on a busy Mac) nor a restart repeats it; a countdown ("wakes in ~29 min") is not a change; a heartbeat
  that did not reach Main is tried again. Real data: 308 of 1,218 heartbeats in a week repeated the one before word for word.
- **4. Read-only check agents on Sonnet** (`shared/spawn-model.ts` `spawnModelFor`, `pickSpawnModel` in conductor-tools). Reviewers
  (conductor_review, role reviewer, a brief that opens "You are an independent reviewer") and checks whose title or first line
  says check / verify / monitor / review / audit / close-out with NO change word anywhere (`CHANGE`: fix, commit, push, merge,
  release, deploy, update the…). Builders, release hands and researchers keep the usual model; only Claude, only down from
  Default / Fable / Opus. Stored as the chat's model before its first start (kv `conductor.checkModel:`); a later
  `conductor_send_to_session` with a change word lifts it back (`liftCheckModelFor`: stored pick cleared, `setLiveModel` on the
  running session, kv `conductor.checkLifted:` so a window's stale pick cannot start it on Sonnet again). Replay on 431 agents:
  153 to Sonnet, 2 of them ever committed (both reviewers); saves ~$13 a week on that data (`spawn-model-real.test.ts`,
  SPAWN_ROWS / SPAWN_OUT). Most "check" agents on Opus edited or committed (18 of 71, $2.5k): they stay.
- **7. "Continue at this cost?"** (`shared/keep-until-done.ts` `COST_ASK_USD` 200, `runCostFrom`, `costAskNotice`). A
  keep-going-until-done run (from the switch or the person's last message) that has used $200 (list price, from its `turn_end`
  `costUsd`) is not sent on: the card reads "Paused at $212 this run (over $200): continue at this cost?" and Main is told once
  per run to ask the person with an ask block (Continue / Stop here); Main's send starts a new run. Real data: the Go migration
  chat would have been asked on 16 Dec at 14:15 and 16:28 (after which it spent $62 and $835 more).
- **8. One-hour prompt cache for every agent process** (round 2, "can we optimise token usage even more?";
  `.superagent/token-savings/round2/`; `shared/cache-ttl.ts` `cacheTtlEnv`, added to the agent's env in `claude/session.ts`).
  Claude Code gives the main conversation the 1-hour cache only on a subscription within plan; an API key or usage credits
  get 5 minutes, sub-agents always 5 minutes. Agents pause longer than that all the time, and every pause re-wrote the
  whole conversation (18 Dec, mostly on the API key: 83% of cache writes were 5-minute ones). Now every agent process gets
  `CLAUDE_CODE_PROMPT_CACHE_TTL=1h` and `CLAUDE_CODE_SUBAGENT_PROMPT_CACHE_TTL=1h`, unless the person set them or
  `FORCE_PROMPT_CACHING_5M`. Not for one-shot `claude -p` runs (titles, side questions, routines): one request, cheaper on
  5m. Remote (SSH) agents keep the server's own setup. Real week replayed (`ttl2.py`, higher write price included): Mains
  −$340, workers −$387 against 5m, sub-agents −$239: ~$967 a week (13%) at the API-key mix, $281 (4%) at last week's.
  Checked on CLI 2.1.352 (`ephemeral_1h_input_tokens` for both). Cache writes are the biggest cost line ($3.5k of $7.3k a
  week), so look at misses first: `misses.py` / `warm.py` say why each one happened.
- **Round 3** (2026-12-18, "keep finding more area to save"; `.superagent/token-savings/round3/MEASUREMENTS.md`): measured, nothing
  built, since no candidate left is free of a quality question. Biggest: oversized CLAUDE.md files in agents' context (~$200/week:
  wepush-backend $112, this file $71; the CLI already shows agents only its first ~1,166 lines), the agents list in the state block
  (~$57 if unchanged lines were shortened on every message; $13 if only on notices; kept whole on purpose), quiet heartbeats (~$110,
  mostly before 2.1.32). Re-measure misses and heartbeats after a week on 2.1.33 before trying more.
- Tests: `shared/cache-ttl.test.ts`, `shared/model-fallback.test.ts`, `main/agent-model-hold.test.ts`, `shared/conductor-watch.test.ts`,
  `main/conductor-watches.test.ts`, `shared/spawn-model.test.ts`, `shared/keep-until-done.test.ts`, `main/keep-until-done.test.ts`.

## Claude Code updates

`src/main/cli-updater.ts` (+ `shared/cli-update.ts`) runs the CLI's own
`claude update` 90 s after launch and every 12 h, unless Settings → Agents →
"Keep it up to date" is off (`cove.cliAutoUpdate` = '0', default on). The
picker's model list is the CLI's, so a new model (Fable 5.2…) reaches the user
once the CLI is new enough; the CLI's background updater had sat two weeks
behind (2.1.314 → 2.1.325). Running chats keep the version they started with.
Skipped in a test run (`COVE_USER_DATA`, `COVE_E2E_CLAUDE_BIN`).

## Conductor (experimental, 2.1.3-beta.47)

A project can have one **Main** chat that starts, routes to and closes **worker sessions**
(`src/main/conductor-store.ts` rows, `conductor-tools.ts` tools and IPC, `shared/conductor.ts`
pure helpers, `components/ConductorPanel.tsx` the agents list). Plan and mockup:
`.superagent/cto-mode/plan.md`, `mockup.html`.

- Rows: `workspaces.conductorChatId / conductorNextTicket / conductorRouting`,
  `chats.conductorParentId / ticketNumber / conductorClosedAt / conductorSummary`. A chat is a
  session of the project when its `conductorParentId` is the Main; its ticket (#101…, per project)
  stays through disconnect/connect and close/reopen.
- Started from the project's right-click menu (`workspace:menu` in index.ts sends `start-conductor`; the renderer's `StartConductorModal` asks Start clean / Connect the N existing chats, then opens the Conductor view). `startConductorDialog` in conductor-tools is the old native-dialog path, kept for its unit test.
- The Main chat's agent gets `conductor_*` MCP tools only for that chat
  (`registerConductorTools` checks `conductorOfMain(chatId)`), and a briefing: its job and the
  live session list, through `setConductorProbe` in prompts.ts for all three agents. **Do not
  import `companion/log` or `prompts` from conductor-tools directly**: the cycle broke start-up
  (`logBus` used before it existed). The probes (`setGeneratingProbe`, `watchConductor(logBus,
  hookBus)`) are handed in from index.ts.
- `watchConductor` writes a one-line summary when a worker's turn ends and marks "Needs you"
  while an approval of its is open; the panel and sidebar read them.
- **Agent states are honest** (`shared/conductor-state.ts`; set after cards showed DONE for a
  proposal awaiting a go, builds still running, and agents queued behind the load gate). Groups:
  Needs you · Working · Waiting · Done · Closed (no Idle group: stopped-but-unfinished is Waiting).
  `agentStatus` is the one place and returns a short reason: closed > open approval > turn running
  > ask block or plain-text question > a person/Conductor mark > live
  background tasks/Monitors/sub-agents (`backgroundOfChat` in companion/reaper.ts via
  `setBackgroundProbe`; Working, never Waiting or Done) > keeper about to nudge (`keeper.pending`) > review >
  the state judged from the last reply (`judgeReply`, saved at each turn end in
  `chats.conductorState/StateWhy/StateBy/StateVersion`). Done needs a finished report and nothing
  alive; commits only on its branch read "Done · not on main yet". Reasons are a word or two
  (`waitReason`: build slot, CPU, e2e run, CI, deploy, review, a reply, background task, not
  finished), shown as "Waiting · build slot" (`stateLabel`). `judgeReply` reads the worker's status
  line first (DONE / NEEDS YOU: … / WAITING ON …, asked for in every brief by `guardDelegation`
  with `STATUS_LINE_RULE`); unsure is never Done. Bump `STATE_RULES_VERSION` when the rules change:
  `recomputeStates` re-judges older rows on start. A user message clears marks and the keep-going
  note. `ConductorSession.state`/`stateWhy` are the truth; `status` keeps four values for older
  phones (`legacyStatus`); the overview (sidebar, phone, companion `conductor: 4`) counts the same
  states. Marks: `conductor_mark_session` (Main), `conductor:mark` (card's Mark done / Not done).
  Waiting's look (calm cyan, hourglass, slow breath): `agent-state.css`.
  **Needs you = a request with choices, answered on the card** (rules v4, 2026-11-30; v3 had let a
  plain-text question through and users opened agents that asked for nothing). Only two things are
  Needs you, both from a real pending object, never wording: an open permission prompt
  (`PendingApprovals` in main/pending-approvals.ts: opens with the hook's `approval`, ends with its
  `approval-end` AND with the agent's turn end) and an ask block (`pendingAsk`: question, options,
  `next` = one line on what happens after the choice, from the block or the sentence before it).
  Everything else is never amber: a plain-text question (`endsOnQuestion`) makes an unfinished agent
  "Waiting · your answer" and a finished one Done; a NEEDS YOU status line without an ask block is
  Waiting; "needs your go" wording, a proposal, an old saved needs-you and Conductor's keep-going
  note give Waiting/Done plus a quiet "Check this agent" (`check`). The card shows the request
  itself (`ConductorCardAsk.tsx`): question, option buttons, "Other…" for an own answer, the next
  line; permissions get Allow / Deny. One click sends it like a click in the chat (`conductor:send`
  / `conductor:answer`) and the card leaves Needs you at once with "Sent: …" (`lib/card-answer.ts`
  keeps the answer until main catches up or it expires; a failed send shows the request again
  with why). Opening an agent that has a request lands on it (`cove:show-request`: EasyChat scrolls
  the live ask / permission into view and flashes it). There is no second Needs you banner anywhere
  (the strip `FleetAsk` in an opened agent was removed). Every brief carries `ASK_RULE` (ask blocks
  with 2-4 options and a `next` line; permissions via the approval card); Main is told to send a
  plain-text question back to be re-asked as an ask block. **Phone** (companion `conductor: 5`):
  `ConductorSession.ask` ({question, next?, multiple, options:[{label, hint?}]}) and `.approval`
  ({requestId, preview, line, risk?, root?}) are on every `conductor.get` session that needs you;
  answer an ask with `conductor.send` {chatId, text} and a permission with `approval.answer` {id,
  approve}. Progress shows no phase guess for a stopped or asking agent, Done is 100%, and the
  number never repeats "needs you". Tests: `conductor-state.test.ts` (real replies in
  `shared/fixtures/needs-you-finished-2026-11-29.json`), `pending-approvals.test.ts`,
  `card-answer.test.ts`, `conductor-card-ask.test.ts`, `e2e/conductor-answer-card.spec.ts`;
  real data `e2e/conductor-needs-you-real.spec.ts` (COVE_PERF_DATA, NEEDS_SHOTS, NEEDS_LABEL,
  NEEDS_BEFORE + COVE_APP_OUT for an old build). Real-data check:
  `e2e/conductor-states-real.spec.ts` (COVE_PERF_DATA, STATES_SHOTS).
- **2026-12-11 (#293, "i answered it by typing and its still there")**: the rule below is now stricter: ANY message the person types in the agent's chat after an ask closes it, a question back included (it used to stay open for `?` / what / why…; the agent re-asks with a new ask block if it still needs the choice). `isQuestionBack` no longer decides. Tests `shared/ask-link.test.ts`; e2e `ask-typed-answer.spec.ts` (fails on the old rule).
- **A question is open only until the person answers it in any way** (2026-12-04, "still a lot of time questions are outdated"; `askThread` in shared/ask-link.ts is the ONE rule, `isQuestionBack`). A pick, a newer ask, the agent closing it, or the person's own words close it: any message of theirs in the agent's chat that is not a question back (`?` anywhere, or opening with what/why/how/which/…/"will we"/"should we") answers it at once, before the agent replies ("1-2 mins", "all good forget it"). A question back leaves it open (#109). `[Conductor] …` nudges without a source are notices (`threadRows`). "Not now" (set aside) and Later are untouched. The phone and iPad read `state`/`ask` from the Mac, so there is no second derivation. Real data (clone, 2026-12-04 11:59): Needs you before 2 (film-projects #101 stale for a week, wepush #143 real), after 1. Tests `shared/stale-asks-2026-12-04.test.ts`; `e2e/stale-asks-real.spec.ts` (COVE_PERF_DATA, STALE_DUMP, STALE_SHOTS, STALE_LABEL, STALE_ABSENT=film-projects#101, COVE_APP_OUT: fails on the old build); opt-in table `shared/stale-asks-real.test.ts`.
- **Waiting means waiting; Stopped is its own quiet section; the Conductor tidies itself** (2026-12-01, rules v10; the person on mff-landingpage's "WAITING 17": 13 finished reviewers and old agents with no status, "why so many in waiting man?", and Main only explained). `shared/conductor-state.ts`: `idle` is now a real state, shown "Stopped · no report / no DONE line / access" (`isStoppedWhy`: not finished, no DONE line, no report, stopped, stopped on an error, access, your go/decision with no ask block or permission): the list's section below Done, collapsed by default (`cove.stoppedOpen`, a toggle row; the Stopped segment and a search show it), per row hover buttons **Ask for a report** (`conductor:ask-report` → `askForReport`: a short "[Conductor] end with your status") and **Close**. Waiting keeps only real waits (build slot, CI, a reply, a WAITING ON line, your answer / asks you…). A **reviewer** (`conductorReviewOf` or titled "Review: …", `isReviewerRow`) whose last reply has a VERDICT line is Done (`judgeReviewer`, in `judgeLatest` and at turn end; `StateInput.reviewer` skips "not on main yet"). Reviewers close by themselves (`conductor-autoclose.ts`, `autoCloseSweep`): once the verdict was seen (the #220 seen gate; `reportedAt` is set when the verdict reaches Main), or at once when the change it reviewed landed, its author closed or a newer review replaced it (`reviewedGone`). **`conductor_tidy`** (Main; `tidyProject`) closes finished reviewers and finished-and-landed agents and asks every stopped agent for a report; the person asking about clutter is its permission (`person_asked`); Main's prompt says to call it and answer in one line, never just explain. Heartbeat: `createWatcher` `deps.tidy` runs `tidyProject(…, {personAsked:false})` every tick (reviewedGone only, no LLM); the heartbeat text lists only real waits and says what was tidied. Migration: `STATE_RULES_VERSION` 10 re-judges every saved state on first launch (`recomputeStates`; reviewers become Done). The iPhone still reads `idle` as Waiting (companion unchanged; `fixtures/agent-states-agree.json` regenerated). Tests: `shared/conductor-clutter.test.ts` (the exact list: 13 reviewers/old agents + the real waits), `conductor-autoclose.test.ts`; real data `e2e/conductor-clutter-real.spec.ts` (COVE_PERF_DATA = a CLONE, CLUTTER_SHOTS, CLUTTER_TAG, COVE_APP_OUT for an old build inside app/; reopens the screenshot's agents in the copy, launched via quiet-launch; before: Waiting 17, after: 0 reviewers/old agents waiting, heartbeat closes 6 reviewers, `conductor_tidy` the rest).
- **A timed poll is a wait, not work** (2026-12-16, WD-549 "it is so stupid here": an agent that had submitted to both stores and only polled Apple every 20 min in a background loop read Working, and the Conductor's Done mark flipped back to Working). `shared/bg-poll.ts` `pollOf`: a live non-sub-agent task is a poll when its command sleeps 60 s+ or its description says "every / again in N min", or it is a CI watch (`gh run watch`), and its command builds/tests/serves nothing. The reaper keeps each Bash/Monitor call's command by tool_use id (`toolCommands`, `pollsOfChat`, probe in `setBackgroundProbe`). `isWorking` (card state, capacity count `activeAgents`) leaves polls out; `isActive` (sleep, close guard, honest-Done, stall) still counts them, so a poll is never stopped or called finished. Only polls live: "Waiting · Apple review, checks every 20 min" (`pollWhy`); a hand Done mark holds and reads "Done · still checks Apple review every 20 min" (`pollStillWhy`). Tests `shared/bg-poll.test.ts`, `companion/reaper.test.ts`; real data `e2e/conductor-poll-wait-real.spec.ts` (COVE_PERF_DATA, POLL_SHOTS, POLL_TAG, POLL_PROJECT, POLL_TICKET, COVE_APP_OUT + POLL_EXPECT=0 for an old build; launch through `quiet.cjs` copied into the build's main/).
- **A Waiting card says why** (2026-12-14, WD-374 "Waiting 86%": "it should also say why it is in waiting state?"). `shortWhy` / `stateLabelShort` (shared/conductor.ts): no parentheses, no clock times or zones, the first clause, ~44 chars ("Prod digest runs 15 Dec"); the whole reason is the tooltip. The open meter grows for it ("Waiting for … 86%"), a narrow list's meter shows the reason alone (`.cr-meter-r`), the compact column and the hover peek keep "Waiting" in the pill and put the reason on a line of its own under it (`cr-why`, `hpk-why`, two lines). **Time waits keep their date and zone**: `resolveUntil` (shared/agent-wait.ts) gives a `time` wait its exact moment `at` ("08:30 UTC on 15 Dec" said on 14 Dec; no date = the first such time after it was said); it had been read as "08:30 today", so WD-374 was "already happened" and woken a day early. `conductor.wait:` is main-owned (shared/kv-owned.ts): the window's stale copy kept putting a 3 Dec wait back at every start. `checkWaits` never writes back a row that changed while its facts were read, and `seedWaits` replaces a kept wait marked over when the agent's latest words wait on something else. Tests `shared/wait-reason-short.test.ts`, `shared/agent-wait.test.ts`, `main/conductor-waits.test.ts`; real data `e2e/conductor-wait-reason-real.spec.ts` (COVE_PERF_DATA, WAIT_SHOTS, WAIT_PROJECT, WAIT_KEY, WAIT_EXPECT).
- **A Waiting reason is plain words** (2026-12-16, "if its waiting it should say why": cards read "Personaction: Pung picks what to release for…", cut at 44 chars). `withoutWaitKind` (shared/conductor-state.ts) drops the kind an agent wrote into its words (`person_action:`, `external:`…) in `shortWhy` and `waitPhrase`; `shortWhy(why, max)` says ISO dates as "17 Dec", ends a long reason on its comma and never on "for/to/the…"; the compact card's own reason line uses `LONG_WHY_MAX` 96 (two lines, the pill keeps 44) and says what "a new message" means. The real-data spec switches to the project's space first.
- **The Conductor finishes things itself; "Waiting" is never a mislabel** (2026-12-13, "why conductor leave a lot of agent to review???"). The close gate's "Not finished: unsaved/unmerged work" note used to read as the person's own Not finished mark, i.e. "Waiting · stopped before finishing", under agents whose report said Done and reviewers with a VERDICT. Now (`shared/finish-line.ts`, `tellFinishLine` + the finish step of `tidyProject` in conductor-tools, `handStatus` in conductor-state): unsaved edits → the agent is TOLD (once per leftover, 6 h) to commit and push finished work or discard junk, its own call, Superagent never touches the files; the card meanwhile reads "Stopped · unsaved work" (never Waiting); unmerged commits stay ask-first and read "Waiting · not on main yet: <repo>: N commits off main (<sha> <subject>)" (`offMain` from ship-facts.ts); a reviewer never gets the mark (it stays Done, is told to tidy, old marks are released without git). The heartbeat (`conductor-watch.ts`) now also fires for Ready-to-check agents and carries `PICK_UP_RULE` (also in Main's prompt): start or send whatever an agent can do; the person's list holds only a device, a go, credentials, payments. The finish step looks at 4 agents per pass (git per agent). Tests `shared/finish-line.test.ts`, `main/off-main-words.test.ts`; real data `e2e/finish-line-real.spec.ts` (COVE_PERF_DATA a clone, FINISH_SHOTS; stand-in claude), opt-in `shared/finish-line-real.test.ts` (FINISH_ROWS).
- **Proactive close** (2026-12-13, "conductor should be more proactive please! fix the app", the 9th ask in 42 min; supersedes the earlier "close only after the person saw the report" for work that is on main). `autoCloseDecision({eager})` (passed by `autoCloseSweep`, every 30 s): Done + commits all on main + nothing open closes after the 2 min grace, reviewers once the verdict is in; never with commits off main, a hand mark, an ask or running work. `readyDeviceOnly` (shared/conductor-ready.ts): a Ready to check agent whose only gap is a real-device check and whose work is on main becomes Done · "device check" (`promoteReadyDone`) and then closes; the check is the person's to-do, the close line says so. `conductor_close_session` closes at once when git says nothing is off main and nothing is open; otherwise the person's ask lifts the "not seen" check, by pattern (`personAsksToClose`, now also delete/remove/clear and "what we dont need") or by `person_quote` (their words verbatim, last 30 min, `quotedByPerson`). The `[Superagent] Finished:` text and the heartbeat (`PICK_UP_RULE`) tell Main to mark done and close first, report after. Tests in `shared/finish-line.test.ts`; real data `e2e/finish-line-real.spec.ts`.
- **One visible working state** (2026-11-30): `EasyChat`'s live timer and floating chat read the
  published Conductor session, like the card/header/fleet/sidebar/relay. Local generating/thinking
  flags still assemble the stream and drive retries; they do not decide a Conductor status.
  `stateLabel` retains Working reasons. `companion/reaper.ts` tracks live task IDs (full lists
  replace, finish notifications remove), broadcasts activity changes, and never infers activity
  from a `WAITING ON` report. Targeted real-store check: `e2e/conductor-working-real.spec.ts`
  (`COVE_PERF_DATA`, `WORKING_SHOTS`), including parent-running → children-running → children-finished.
- **A card that changes section lingers, then glides** (2026-12-03, "when answering … it disappeared right away"; `shared/section-linger.ts` the rules and numbers, `renderer/src/lib/use-section-linger.ts`, `.lingering` / `.cr-linger-pill` / `.arrived` in card-motion.css; iOS `Protocol/SectionLinger.swift`, same numbers). A card whose state group changes (Needs you → Working, Working → Waiting / Ready / Done…) keeps its old PLACE for `LINGER_MS` 1000 (`lingerPlace`, composed with the composer's `holdPlace`): dimmed, a quiet "→ Working" tag that takes the pill's slot (a real element in the `.cr-top` flex row, so a long title truncates before it instead of running under it; the hover toolbar, its mask and padding are off while lingering, or the mask hides the tag; iOS puts `lingerTag` in the same pill slot); then `useCardMotion` glides it (the `lingerSig` dep) and `.arrived` flashes a soft ring for `ARRIVE_MS` 1100. The card's own state, pill and the Conductor's data are real at once; cards changing within `BATCH_MS` 200 of each other are released together; none while reduce-motion (the glide is the existing short fade), for Closed, on a first load or another project. Full list and compact column are the one ConductorPanel. Tests `shared/section-linger.test.ts`, iOS `SectionLingerTests`; real data `e2e/conductor-linger-real.spec.ts` (COVE_PERF_DATA, LINGER_SHOTS, LINGER_LABEL).
- **The narrow agents column: the title gets its own line, the order stays** (2026-12-04, the person on the 260px column: titles read "Re…", "Bir…"; first try moved the state and icon order and they objected: "why are you changing the hierarchy? number first like before"; `conductor-compact.css`, end of the file). Row 1 is the original: kind icon, id chip, badges (moon, running count), status / progress pill; nothing reordered, the state word stays below as before. The ONLY change: `.cr-title` is a full-width line of its own below row 1 (`order: 7`, `flex: 1 1 100%`, two lines before it is cut), and what does not fit on row 1 wraps whole (pills shrink with an ellipsis; the meter is at least 112px and grows for "Ready to check 95%"). Under 300px (container query on `.cd-compact-col`) the ✓ menu and trash show on hover / focus only, and row 1 reserves no corner for them. `narrowReport` (e2e/narrow-checks.ts) flags a 24+ character card title under 85px; real data `e2e/conductor-narrow-agents-real.spec.ts` (COVE_PERF_DATA cloned with cp -c, NARROWAG_SHOTS, NARROWAG_PROJECT=wepush, NARROWAG_TAG, COVE_APP_OUT for an old build: the 240px floor dragged by hand, then 220–420px, light and dark, no overflow, title room). iPad's agents column is phone-width cards, not these, so unchanged.
- **Pictures the Conductor passes along** (2026-12-02, WD-79: Main forwarded the person's screenshot and the agent's chat showed only "/var/folders/…/superagent-pasted/paste-….png, read it"). `conductor_send_to_session` and `conductor_spawn_session` take `images` (absolute paths); pasted pictures their text names (`superagent-pasted|uploads/…png|jpg|gif|webp`, also the iPhone's, which land there too) are found as well (`shared/routed-images.ts`). `deliverRouted` in conductor-tools reads them (`main/routed-images.ts` `loadRouted`, ≤ 6, ≤ 8 MB) and sends them like the card composer does (`sendFromCard`): the agent's chat shows the thumbnail, the model gets an image block, and the paths with their "read it" leave the shown text. A held spawn/send keeps them in its kv record (`images`). The "Sent to" / "Started" receipt shows thumbnails (`ReceiptPictures`, `withRouteImages` in EasyChat, also for receipts saved before this); Move resends them (`conductor:send` 4th arg, pasted paths only). Main's prompt (Context rule) says to pass the person's pictures in `images`. Tests: `shared/routed-images.test.ts` (the real brief), `main/routed-images.test.ts`; real data `e2e/conductor-routed-images-real.spec.ts` (COVE_PERF_DATA, ROUTED_SHOTS, ROUTED_IMAGE; a stand-in Main routes a pasted picture over its own MCP config, the agent gets the same bytes).
- **Pictures inside a question** (2026-12-01, #240 / #233; `askImagesIn` in shared/agent-images.ts, `askEntry` in conductor-tools, `AskImages.tsx` + `ask-images.css`, `liftAskImages` in assistantSegments.ts). A question shows ONLY the pictures of the message that holds its ask block (its markdown images, with alt text as captions, plus picture paths the ask block itself names), never the agent's older or newest pictures ("the picture is unrelated"). `ConductorSession.askImages` carries them (phone too; `conductor.image` serves them). Drawn inside the question, above it: up to four tiles 220-320px (`auto-fill, minmax(220px, 1fr)`: a fixed max made auto-fill count one column), a "+N more" tile; under 460px (container query) the first full width and a "+N more" line; 16:10 opaque tiles reserve their height, load when near, a gone file drops out; a click opens the lightbox (← / → through the question's pictures, then the agent's others). While a card's question is open its general strip (`.cr-pics`) is hidden (CSS `:has(conductor-card-ask)`), back once folded, set aside or answered. In a chat (the agent's own, Main's relayed copy) picture-only lines right before the ask block move into it (`liftAskImages`; keys `<msg>:md:<n>` so the chat's lightbox steps on). Esc while the lightbox is open closes it, never "Not now" (`overlayOpen` in app-shortcuts' question keys). iOS: `AskPictures` in ConductorAgentsView.swift, same rules. Real data: `e2e/conductor-ask-images-real.spec.ts` (COVE_PERF_DATA, ASK_SHOTS, ASK_LABEL, ASK_TICKETS, ASK_EXPECT=233:0,240:7…, ASK_CHECK=0 + COVE_APP_OUT for an old build; launched via quiet.cjs).
- **A question folded for now** (2026-12-01; `lib/ask-collapse.ts`, `ConductorCardAsk.tsx`, `.cr-qfold` / `.cr-qhide` in agent-state.css). The ^ in a card's question folds it to one row: "Asks you: <question>" (two lines at most) and Answer; clicking the row, the card's ⌄ (then labelled Question) or → opens it, ← folds it (plain arrows on the focused card, else the last picked one; never while an agent is open or text is edited, so it does not clash with ↑/↓/Return/Esc). Folding is NOT "Not now" (set aside): nothing is answered, the card stays Needs you and counts. A folded card may be slim; the slim rule keeps `.cr-qfold`. Stored in localStorage `cove.askFolded` as {chatId: askSig}; `pruneAskFolds` drops it when the question is answered or replaced, so a new question opens out once. Like the phone's collapsed needs-you row (iOS ConductorSummary). Tests: `ask-collapse.test.ts`; real data `e2e/conductor-ask-fold-real.spec.ts` (COVE_PERF_DATA, FOLD_SHOTS, FOLD_PROJECT=wepush, FOLD_TICKET=143).
- **States set by hand** (2026-11-30; `AgentStateMenu.tsx`, `agent-state-menu.css`, `handStatus` in shared/conductor-state.ts). A ⋯ menu on every card (and in its expanded actions) offers Not finished (Waiting · not finished), **Later** (new state: work left, nothing running; quiet hollow-ring look; list order Needs you → Working → Later → Waiting → Done; own filter segment, sidebar count, fleet group), Finished, and Reopen for closed ones; Not finished / Later take a one-line note shown on the card (`ConductorSession.hand`, and in Main's state block). `setHandState` in conductor-tools is the ONE way (the card's `conductor:mark` and `conductor_mark_session` both use it); stored in `chats.conductorState*` with `conductorStateNote/At`. A mark beats idle automatic judgements, but not closed, an open approval or actual activity (turn, sub-agent or background task); it holds until the agent's next turn (`clearMarks` on the `user` event; a turn end does not overwrite a mark). Tests: `conductor-state.test.ts`, `conductor-store.test.ts`; real data `e2e/conductor-hand-state-real.spec.ts` (COVE_PERF_DATA, HAND_SHOTS, HAND_BEFORE + COVE_APP_OUT for an old build).
- **Opening a Conductor focuses its message box** (2026-12-01): EasyChat focuses Main's composer when Main becomes the chat on screen with no agent open over it (sidebar click, switching projects' Conductors, back from an opened agent, closing Settings) and on `cove:conductor-opened` from `openConductor` (already on screen). Never on a re-render or a notice, and never from a field in use, an open dialog or menu (`mayTakeFocus` in `lib/composer-autofocus.ts`). e2e `conductor-focus.spec.ts`; real data `conductor-focus-real.spec.ts` (COVE_PERF_DATA, FOCUS_SHOTS).
- Routing (Confirm / Auto) is a pill in Main's composer (`RoutingPill`); the mode is in the Main's briefing.
- e2e: `conductor.spec.ts` (tools over HTTP; a stand-in `claude` for spawn/send/summary).
- **Permission requests: one request, one look, everywhere** (2026-12-01). Agents' permission
  requests sit in a strip right above Main's message box (`ConductorEscalations.tsx`, own
  `approval-strip.css`), in the chat's layout so the transcript gives up the room and stays pinned
  to its newest message (it used to be pinned at the top, over the conversation). One line (agent
  name, key, #number, what it wants) with the amber careful tag outside the cut text, "Show command"
  opening the same two-line preview with Show all (`CommandPreview` in ApprovalAsk.tsx) upward;
  several waiting: the first shows, "+N more" lists them. The answer is `PermissionButtons.tsx`
  (`permission-buttons.css`) on the strip, the agent's card (slim and full) and a chat's own
  request card (`easy-guard`, a normal chat or the agent opened beside Main): **Allow · Deny ·
  Inspect**, macOS's words, the same pills; the chat card adds a quieter "Allow for this turn".
  Keys (`lib/approval-keys.ts` + `lib/use-permission-keys.ts`, hints on the buttons and in their
  tooltips): ⌘↩ Allow, ⌘⌫ Deny (Esc while the request has focus), ⌘I Inspect, ⌘⇧↑/↓ page; only ⌘
  chords; ⌘↩ approves even with text typed (2026-12-15, the text stays unsent), other chords give way to a field with text (⌘⌫ deletes); with nothing
  pending nothing listens. Picked against #216's sheet (⌥↑/↓ and ⌥⌘↑/↓ and ⌘⇧I are taken there).
  Where the keys do not reach the request right now the hints stay, faded (`keysLive`): removing
  them changed the buttons' width under the pointer and the first click into an opened agent
  missed. Answering any copy announces it (`lib/permission-answered.ts`) and every other copy
  (strip, card, the chat's card through the store) drops it in the same frame; main settles them
  all through `resolveGate`. Real data: `e2e/conductor-approval-strip-real.spec.ts` (COVE_PERF_DATA,
  APPROVAL_SHOTS, APPROVAL_LABEL, APPROVAL_BEFORE + COVE_APP_OUT for an old build).
- `conductor-live.spec.ts`: a real agent as Main (`CONDUCTOR_AGENTS=claude,codex,antigravity`, `CLAUDE_LIVE=1`): Auto starts a titled session, Confirm asks first, a follow-up routes to the existing session.
- **Keeps sessions going** (`shared/conductor-keepgoing.ts` judges a worker's last reply: finished / needs the person / continue; `main/conductor-keepgoing.ts` watches turns, waits 2.5 s idle, sends "[Conductor] …continue"). Cap 6 nudges per run (reset when the person writes), stops on 2 no-progress turns or repeated words, per-session switch (`chats.conductorKeepOff`, card button), count `conductorNudges` (+ `conductorNudgedAt`) shown as a quiet "nudged N×" chip on its card, the narrow list and the fleet hover (`nudgeChip`, `NudgeChip.tsx`; tooltip "Stopped early, so the Conductor told it to continue (N×). Last: <time>."), a block tells Main with a `[Superagent]` message. Never nudges a stopped, failed or closed session or one with an open approval. Tests: `conductor-keepgoing.test.ts` (both), `e2e/conductor-keepgoing.spec.ts`.
- **agent_status, and protocol out of sight** (2026-12-01: every follow-up showed "As in your brief: end with one status line…" as the person's bubble; mid-turn narration read as a finish; #253's DONE release read "Waiting · your decision"; #233 sat on "waiting on beta.89" hours after beta.90 shipped). `shared/agent-status.ts`, `shared/agent-wait.ts`, `main/conductor-waits.ts`. (1) **Protocol is never in the visible message**: a worker's standing rules (`workerProtocol`: STATUS_TOOL_RULE, STATUS_LINE_RULE, ASK_RULE, PROGRESS_BRIEF, LIGHT_CHECKS_BRIEF) are its system prompt (the conductor probe for worker chats, once per agent); per-task extras (TICKET_HANDS_OFF, VERIFY_BRIEF) go through `queueHidden` (kv `conductor.hidden:<chat>`) into the next hidden turn prefix; a worker whose agent started before it became a worker gets the rules in its first prefix (`protocolGiven`). `guardDelegation` returns `{text, hidden}`; RULES_REMINDER is no longer sent. Old transcripts: `withoutProtocol` drops paragraphs that open with a known rule (old wordings too) in the window (`protocolItems` in EasyChat), the stored user event (`userDisplayText`) and the phone (`clipForPhone`). (2) **agent_status** (MCP, workers only: `registerWorkerTools`): state done | needs_you | ready_to_check | waiting_on | working, summary, ask, waiting_on, `wait` (structured). The call rides on the `tool` event (`agentStatus`, from transcript.ts) and is folded into its turn's last reply (`foldStatusRows` in store.ts `tailChatTexts`/`tailChatEvents`, and watchConductor's turn end) as the old protocol text: its ask as an ask block, its state as the status line (`DONE (agent_status)` is final, no body words override it). So every reader (state, finish report, ask card and sync, nudge gate, keeper, stall) takes the call first; a turn without it is read from its words. The window hides the call's row and shows its ask as the turn's question; the phone gets it as `hidden`. (3) **State never from passing words** (rules v9): no SOUNDS_NEEDED anywhere; a DONE report is held back only by its line, a question it ends on, an offer in its last paragraph or explicit open items. An ask answered in words closes once the agent's later report waits on something that is not the person (`movedOn` in ask-link.ts). (4) **Waits are checked**: a turn that ends waiting (tool `wait`, else `inferWait` of its WAITING ON words; never its own run) is kept in kv `conductor.wait:<chat>` (seeded at start from saved states); every 3 min and after each turn end `checkWaits` looks: agent (#N done / closed / gone), release (desktop `v*` tags, TestFlight "build N for TestFlight" commits), person_action (the installed app's version), external (a CI run via `gh`), time. Happened or stale: the card reads "Waiting · on something that already happened: …" (+ check link), Main's state block lists STALE WAITS, and the agent is told once ("[Conductor] What you waited for happened…"; not while working, hand-marked, keep-going off, asking or with an open approval). A free-text wait gets one "Still waiting on …?" after 2 h, to the agent only. Tests: `shared/agent-status.test.ts`, `shared/agent-wait.test.ts` (real #253, #233, #218, #124 in `fixtures/agent-status-2026-12-01.json` and the older fixtures), `main/conductor-waits.test.ts`, `main/conductor-context.test.ts`; real data `e2e/agent-status-real.spec.ts` (COVE_PERF_DATA, STATUS_SHOTS, STATUS_LABEL; `COVE_E2E_WAIT_MS` sets the tick).
- **Never answers for the person** (2026-12-01: #124 asked "NEEDS YOU: OK to switch the Mac's Wi-Fi to DHCP?" with an ask block; the keeper read the reply with code blocks stripped, sent "[Conductor] Answer that yourself: pick the most reasonable option…", and it ran `networksetup -setdhcp Wi-Fi`). `shared/awaits-person.ts` is the one check (an open ask block or NEEDS YOU line in the latest message with no answer from the person since, an open permission, or its question relayed by Main and unanswered); `main/person-wait.ts` applies it. **Every** `source: 'superagent'` send to a chat that is not a Main is refused in `sendToChatOnce` (companion/rpc.ts) while it waits (`nudge-held` in agents.log), so keep-going, stall, restart, slot-free and limit carry-ons cannot skip it; the keeper, stall watcher and restart resume also check it themselves, and the window's own carry-ons (EasyChat `awaitsPersonNow`). Every nudge text carries `NO_SELF_ANSWER`; `ASK_RULE` and the chat system prompt carry `NO_SELF_ANSWER_RULE`. A reply that picks its own pending option after only notices (`selfAnswer`) sets the card's note "Answered its own question…" (row reason "answered its own question", kept through its turn end) and tells Main. Keeper decisions are logged (`conductor-keepgoing`). Tests: `main/never-answer-for-person.test.ts` (the real 14:08 events in `shared/fixtures/self-answer-124-2026-12-01.json`); opt-in replay `shared/awaits-person-real.test.ts` (COVE_PERF_DATA, AWAITS_OUT); real app `e2e/never-answer-for-person-real.spec.ts` (COVE_PERF_DATA, NEVER_SHOTS, NEVER_PROJECT).
- **Drag an agent into the Conductor's message box** (2026-12-11, "drag the agent and drop to conductor"; `lib/agent-chips.ts`, the literal-chip half of `lib/mention-pills.ts`, `dragProps` in ConductorPanel, `dropAgent` in EasyChat). Any card (full list or compact column, closed ones too) carries `application/x-superagent-agent-ref` beside the group drag's type (`effectAllowed` copyMove; a closed card never sets `dragging`, so groups refuse it). Over Main's chat (only `conductorMain`) the box lights (`.agent-drag-over`) and a label above it says "Drop to mention #232 Title"; while the card is in hand anywhere the box has a quiet ring. Window listeners are in the capture phase (bubbling ones never heard it). The drop puts `#232 Title` (title cut at ~44) as plain text at the caret, drawn as an accent mention pill (a MentionMap key with a space is a literal chip); Backspace removes it whole; several work. Sent (and drafted) as `agent #232 "Full title"` / `agent WD-412 (#238) "…"` (`agentName`). Starting a drag clears the hover peek and toolbar. Tests `lib/agent-chips.test.ts`; real data `e2e/conductor-drag-mention-real.spec.ts` (COVE_PERF_DATA cloned, DRAGREF_SHOTS, DRAGREF_PROJECT).
- **The Conductor answers an agent's ask: relay and self** (2026-12-10, "conductor should have skill to answer the question to the agent as if user click on the answer"; `shared/ask-answer.ts` the pure rules, `main/ask-answerer.ts` the checks and delivery with no Electron, `conductor_answer_ask` + `answerDeps` in conductor-tools, `main/self-answer-setting.ts`). The tool goes through `ledger.answer` (the click's path: claim, record, `askFromDot`, `asks:changed`, the Conductor looks again), so the card, the phone's state and "ASKS THE PERSON" close; the text sent is the label (several joined by ", "), as a click sends it. **relay**: the person answered in prose in THIS turn. `quote` must be verbatim inside a message the person wrote since Main's last turn end (`pendingPersonMessages`: a notice, heartbeat, watch or nudge turn has none, so it refuses), newer than the ask, at least 60% of that message, not about another #N; `matchPick` takes the whole label, "yes"/"no" when one label starts so, "the second one" / "option 2", several for a multiple ask; a question, a negation or hedge ("not", "but", "actually"), two options, none, or a free-text answer on an ask with no "Other…" refuse. Ask already answered / aside-then-gone / newer ask (the `ask` id "N/xxxxxxxx" is checked against the open question) / any open permission or sign-in of that agent refuse. **self**: only when the person's own saved decision NAMES the option: a rule (`basis.kind rule`, looked up by id, enabled), a decision or preference note written BEFORE the ask, a verbatim message of theirs, or their earlier answer to the same question (a click, never an earlier self-answer). `askRisk` reads the question, every option, hint and `next` and refuses releases, deploys, TestFlight / App Store, merges / pushes to main, anything destructive or closing, mail, ticket status / tags / assignee / dates, payments, credentials / logins, system or network settings, permissions, databases; a coin flip, a multiple-choice ask, "Yes" alone (nothing to name), a negated decision, an ask under 60 s old, one the person opened (`seenOf` after the ask) or wrote about (#N / key in Main after it), a repeat after a self-answer, 3 in an hour per agent, and Settings → Conductor → "Answer simple questions for me" off (`conductor.selfAnswer` '0', default on, main-owned) all refuse. A self-answer posts ONE line in Main's chat ("Answered #214's question with \"X\" because rule: …"), writes `<userData>/self-answers.log` (reason + decision) and kv `conductor.selfAnswers`; the ledger record has `via: 'auto'` + `why`, so every copy reads "Answered by the Conductor: X, because …" (`settledLine`). The agent itself sees only the label, as with a click (it cannot tell). Prompt: `conductor.ts` "conductor_answer_ask has two modes…" next to the relay rule; SAFETY_FLOOR says the same. Tests: `shared/ask-answer.test.ts`, `main/ask-answerer.test.ts` (real ledger); real data `e2e/conductor-answer-ask-real.spec.ts` (COVE_PERF_DATA = a clone, ANSWER_SHOTS, ANSWER_PROJECT, COVE_APP_OUT).
- **The Conductor's character and its icon offer** (2026-12-02). `CONDUCTOR_CHARACTER` (shared/conductor.ts, right after the principle in `conductorPrompt`): calm, decisive leader; credits agents, takes the blame, protects the person's time, plain and brief; a voice on top of the rules, never over them. A project with only the generic folder gets ONE in-place offer in its Main chat above the message box (`ConductorIconOffer.tsx`, `shared/project-icon-suggest.ts`): three icons (topic emoji on a tinted gradient from name, README/CLAUDE.md, chat titles; the third is the initials) drawn to a PNG (`lib/icon-render.ts`) + Skip. IPC `project:icon-offer` (null unless Conductor, no `icon:<id>` override, no kv `iconOffer:<id>`, detected icon generic), `-pick` (stores as `icon:<id>`, so sidebar, header and the phone's `project.icon` all show it; refuses when an icon exists) and `-skip`. Real data: `e2e/conductor-icon-offer-real.spec.ts` (COVE_PERF_DATA, ICONOFFER_SHOTS); tests `shared/project-icon-suggest.test.ts`.
- **Placeholder titles are renamed by Superagent itself** (2026-12-07, "sometimes the agent still not renaming the agent name": wepush's "WD-470 Check ticket" kept Main's spawn placeholder through 32 messages; the prompt's rename rule depended on the model remembering). `shared/agent-title.ts` the rules (`placeholderReason`: generic words like "Check ticket" / "Follow-up" / "New task", a bare key, a raw first message; one vague word only for titles the Conductor gave; `retitleDecision`: never a title the person set, only placeholders, once per topic, again only when a new brief opens with another ticket key and the title was ours; `tidyTitle` keeps the key in front; `spawnTitle`: a placeholder spawn title becomes the ticket title the brief quotes, else the key alone), `main/agent-retitle.ts` the work (no Electron; `retitler()` / `retitleSweep` in conductor-tools). Sources, best first: the worker's own `agent_status` `title` (it read the ticket), the ticket title the report or brief quotes next to its key (`ticketTitleIn`), a one-shot `claude -p --model haiku` from brief + latest report (`titleOneShotClaude`). Runs at each worker turn end and once 90 s after start for open agents (test instances only with `COVE_E2E_RETITLE_MS`). Who titled it is kv `agentTitle.by:<chat>` (person: window rename without `onlyIfTitle`, the phone's `chat.rename`, `app_rename_chat`; conductor: spawn and `conductor_rename_session`; agent / auto); `agentTitle.auto:` keeps the once-per-topic record, `agentTitle.topic:` the latest brief's key (main-owned prefix). The window's own auto-naming passes `renameChat(…, { auto: true })` so it is not taken for the person's. The phone shows the Mac's title (receipts prefer the live one), so iOS needs nothing. Real data (clone 2026-12-07): 138 agents in 5 Conductors, 3 placeholders, all wepush "Check ticket" from Main's spawn on "can you check WD-…?" (WD-451, WD-457 closed; WD-470 open). Tests `shared/agent-title.test.ts`, `main/agent-retitle.test.ts`; census `shared/agent-title-real.test.ts` (TITLES_DATA, TITLES_OUT); e2e `e2e/agent-titles-real.spec.ts` (COVE_PERF_DATA, TITLES_SHOTS, TITLES_BEFORE).
- Main acts without asking: the prompt starts with "act on what makes sense"; Confirm/Auto only decide what happens when the target is ambiguous. Titles go through `cleanTitle` (no "Conductor"/project prefix), `conductor_spawn_session` sends work for a ticket that already has an agent to that agent (see "Superagent routes spawns itself" below), `conductor_rename_session` renames.
- Verification: a fixture is not enough. UI briefs get `VERIFY_BRIEF` (real-shaped data, light/dark, 17+ agents, re-open the user's screenshot view) through `guardDelegation`; `landingAdvice` will not propose landing a UI change whose report has no real-data evidence (it tells Main to ask the agent for it first).
- Merging: `conductor_merge_session` (keeps it open) or `conductor_close_session how:'merge'`; the prompt tells Main to offer it, never to merge without a yes.
- Overlap: `sessionsOf` adds each session's changed files (`changedFiles`: diff against main plus uncommitted); `overlaps()` in shared/conductor.ts feeds an "Overlap:" line in the list, the prompt's routing checklist reuses a session only for the same ticket/topic (different topic = new session, even in the same files: worktrees keep them apart, the overlap is settled at merge), and the list flags a "Long queue" (40+ messages).
- The Conductor view: when Main is the chat on screen, ChatDesk lays out Main on the left and `ConductorPanel` on the right (`conductorView`; no toolbar button, the sidebar's Conductor section is the way in). Its toolbar has no chat ⋯ menu (`showMore` is off for `conductorMain`) and no chat-below layout toggle; real-data check `e2e/conductor-header-real.spec.ts` (COVE_PERF_DATA, HEADER_SHOTS, HEADER_CHAT). The panel is a tree: a spine down the left from the root dot, a flat list of cards (Needs you, then Working, then the rest, `orderAgents`; inside each state the most recently active agent first (`activityAt`/`byActivity`: last transcript write, latest sentence, hand-set state; 2026-12-01), held still while the pointer is on the list or for 2.5 s after the arrows moved (`frozen` in ConductorPanel, `data-held` on the tree), then the cards glide (useCardMotion); the fleet strip / ⌥↑↓ from an open agent keep number order (`groupSessions`/`byNewest`); real-data check `conductor-activity-order-real.spec.ts` (COVE_PERF_DATA, ORDER_SHOTS, ORDER_BEFORE + COVE_APP_OUT inside app/, launched via `e2e/quiet-launch.cjs` so no native dialog reaches the screen); a filter All · Working · Waiting · Needs you · Done · Closed with counts, by `groupOf` (`inFilter`/`filterCounts`), remembered per project (`lib/agent-filter.ts`), a dropdown when the segments do not fit and in the compact column (`AgentFilters.tsx`, own `agent-filters.css`); All hides Closed; a search narrows the chosen segment (under All it also finds Closed); real-data check `conductor-filters-real.spec.ts` (COVE_PERF_DATA, FILTER_SHOTS)), each agent its own bordered card with a status pill, its wire running from the spine into a dot on the card's left edge (`cr-*` classes, `groupSessions`/`humanApproval`/`plainText`/`agentTopic` in shared/conductor.ts). Rows show a topic icon (`AgentIcon`, tinted per kind in `.cr-icon.<kind>`): the Conductor picks it (`icon` on `conductor_spawn_session`, `conductor_set_session_icon`; `chats.conductorIcon`), else `sessionsOf` guesses it from the title AND the brief (first user message, `firstUserText`; `guessTopic` in shared/conductor.ts weights the brief's first sentence and its opening word), cached per agent until the title changes; `ConductorSession.icon` always carries the key, so the phone gets it too (a key it does not know falls back to its own guess). Neutral only for an agent with no words at all. Opt-in real-data check: `conductor-icons-real.spec.ts` (COVE_PERF_DATA, ICON_SHOTS), the live step / background agents / branch+files / to-do bar from the store (`busy`, `todos`), and a quiet meta line `WD-231 · #123 · msgs · age`. The list's hierarchy (`agent-cards.css`):
  Working agents are hero cards (~62px, blue-tinted border, pulsing dot): tile · title · progress ·
  pill, then one summary line with the meta. **Pictures** (2026-12-01): an open card (hero, expanded, or kept open by an ask / note) shows the pictures the agent made in a row of their own under the summary (`AgentThumbs`, `lib/thumb-strip.ts`): newest first, one line of same-size 62px-tall tiles, cover-cropped, as many as fit (at least 64px wide, sharing the row up to 104px, at most `MAX_TILES` 6; one tile width per column) and a "+N" tile that opens the first hidden one; a click opens the lightbox at that picture, arrows go through all of them. The row's height is reserved (no jump while they load), they load when scrolled near, a missing file drops out. Never in the meta line or on a slim row (the hover peek shows the first one), and the compact column keeps only its tiny `cr-img-dot`. Real data: `e2e/conductor-pics-real.spec.ts` (COVE_PERF_DATA, PICS_SHOTS, PICS_PROJECT, PICS_CHECK=0 + COVE_APP_OUT for an old build). Every other
  agent is a slim one-line row (34px: tile · title · status chip; Done the quietest) under a thin
  group label (Needs you → Working → Waiting → Done); an ask, an approval or a limit keeps a row
  open with its buttons. A row stays one line under the pointer (2026-12-01: hover-to-open moved
  every card below the pointer); the chevron expands the full summary and chips. **The hover peek**
  (2026-12-01, "did you remove the when hover show a bit more details"; `HoverPeek.tsx` + `hover-peek.css`,
  placement `lib/peek-place.ts`): a slim row's detail floats in a card of its own (portal, fixed), left of the
  row (over Main's chat), else over the list under/above it with the pointer passing through; never over the row,
  so nothing in the list moves. Shows the state word, the summary (3 lines), "Asks you: …" (one line), the running
  chips, the first picture (+N) and the id · msgs · age. A second `createHoverIntent` (400 ms show, 200 ms hide,
  handed straight to the next row, kept while on the peek); Esc, the wheel, a scroll (unless the arrows showed
  it), a press on a row and opening an agent hide it; ↑/↓ show the selected row's. Never on an open card (hero,
  expanded, kept open). A click on it opens the agent. Real data: `e2e/conductor-hover-peek-real.spec.ts`
  (COVE_PERF_DATA, PEEK_SHOTS, PEEK_PROJECT, PEEK_MIN reopens closed agents in the copy, PEEK_LAYOUTS
  "1440,1440w,1000": `w` = Main at 440px so the column is wide; quiet.cjs; row tops/heights before and after,
  per-frame swap, sweep, Esc, wheel, keys, open cards, click). **The hover
  toolbar** (`.cr-actions`; `lib/hover-intent.ts`): shown for the card the pointer rests on after 100 ms
  (`.bar-on`), kept 250 ms after it leaves, handed straight to the next card once one is up; also on keyboard
  focus and while the state menu is open; hidden it takes no pointer (an invisible toolbar used to eat clicks on
  every card's right half). Fixed 28px icon buttons at a fixed place (top 4px, same slim or expanded, so Details
  never moves it), words as `data-tip` tooltips after 500 ms, a catch zone round it so a near miss never opens the
  agent. Nothing is reserved for it at rest: row 1's end fades under it (mask, `--cr-veil`); an expanded card keeps
  it up with room kept (in a column wider than 460px; narrower, it fades in like the others). Row 1 ends on row 2's edge: pill flush right.
  Real data: `e2e/conductor-hover-real.spec.ts` (COVE_PERF_DATA, HOVER_SHOTS, HOVER_TAG, HOVER_W, HOVER_BEFORE +
  COVE_APP_OUT; a streaming stand-in claude, real mouse moves, per-frame metrics and a screencast). Progress is in ONE place: the
  status pill is the meter (`ProgressPill`, 2026-12-01: one 112px width on every open card, the state's word left,
  the number right, its colour filling to the number; 46px with the number only under 400px), no bar of its own, no
  bottom-edge bar and no "%" in the meta. The pill's "· 2 background tasks running" moves to the green count after the
  title (`countFromWhy`) or the running chips. The compact column draws the same `ProgressPill` (112px; 44px, number only, under 250px); the old `ProgressInline` bar is gone and `progress-pill-only.test.ts` fails if it returns. Pulses
  measure the row's own dot. Real-data check: `e2e/conductor-cards-real.spec.ts` (COVE_PERF_DATA,
  CARDS_SHOTS: 38 agents, heights, dot alignment, hover, light/dark, normal/narrow, compact). The browser, To-dos, an opened file or the file tree take the desk like in any chat and the agents move to a compact column RIGHT of the chat: view | Conductor | agents (`cdCompact` in ChatDesk, `ConductorCompactColumn.tsx`, `ConductorPanel mini`, own `conductor-compact.css`). Same cards as the full list, smaller (one-line title and summary, number chip, progress bar from `s.progress`, compact Approve / Deny); its left edge drags (kept per Mac, `cove.conductor.compactWidth`, `clampCompact` in shared/conductor-split.ts leaves the chat and view room first), never narrower than 240px (`COMPACT_FLOOR`), and below 260px the cards keep tile + title. The full view's agents pane keeps 360px (`AGENTS_MIN`) while the window has room; narrower it shows the same compact cards there (`agentsSlim`, ChatDesk `slimAgents`, floor `AGENTS_FLOOR` 240), one `ConductorPanel` either way (two trees remounted it and closed an opened agent). **The chat is never squeezed** (review #236, 2026-12-01: 230px at the 800px window, "M e s s a g e" one letter per line): it keeps `CHAT_MIN` 440 in both layouts; room runs out in this order (`roomFit` / `roomNeed` in shared/conductor-split.ts): the agents narrow to their floor, then the sidebar folds away for now (ChatDesk measures the row as if the sidebar were shown, from `.content`'s left edge so a fold mid-animation never reads as no room, and sends `cove:conductor-room`; App's `autoFold` adds `.sidebar-collapsed.sidebar-auto` without touching `cove.sidebarCollapsed`; showing it meanwhile lays it over the content, `.sidebar-peek`, with the overlay lock, closed by a click outside, Esc or opening a chat), and only then, beside a page or To-dos (`VIEW_MIN` 320), the compact agents column steps aside. **An opened agent is a chat too** (review #245, 2026-12-01: at 1100px, sidebar back, its box read "Messag / e"): with the inspector open (`agentOpen` = the store's `dock` is in this project) the agents pane keeps `openPaneMin` (CHAT_MIN + the inspector's measured `chrome`, `OPEN_CHROME` 72 until measured; `roomNeed('open')`), the sidebar folds for it, and when even then both chats cannot have their room (under ~1000px) Main steps aside while the agent is open (`mainAside`: Main's column kept mounted at no width like a floating chat, `data-aside`; ‹ All agents brings it back). The approval strip's side and buttons wrap, never clip; a choice's hint drops under its label below ~14em; Settings reflows by its own width (container queries: icon-only nav under 640px, Statistics tiles one column under 430px). e2e `conductor-narrow.spec.ts` (fixture, 800/900/1100/1440, the opened agent every 50px from 800 to 1440: chat ≥ CHAT_MIN, box ≥ 200px, no clipped button, no text a few letters wide, an opened agent survives a resize, the peek); real data `conductor-narrow-real.spec.ts` (COVE_PERF_DATA, NARROW_SHOTS, NARROW_LABEL, NARROW_BEFORE + COVE_APP_OUT; every surface at 800–1440, the Conductor, opened agents and an opened agent with a question every 50px, light and dark; every message box on screen, `boxMin`); checks in `e2e/narrow-checks.ts`. A toast that stays up (the bulk-delete Undo) sits over the Conductor chat above its message box (`useToastPlace` in BulkDelete.tsx), never centred on the window where a browser page, a native view above all HTML, would cover it; overlay-guard counts an element still fading in as stacked. No letter-avatar rail any more. Shots: `COMPACT_SHOTS=<dir> npx playwright test e2e/conductor-compact-shots.spec.ts`. **The wires** (both lists) are `conductor-wires.css` + `lib/wire-snap.ts`: the source `.cd-root` is sticky on the chat's edge (a mask on the list hides the gutter above it, a small `--bg-content` patch the spine beside its bend), the spine is one `.cd-spine` element ending where the last branch curves (`--spine-end`), each branch is one quarter-curve box and the dot are placed from the card's first row with CSS anchor positioning (`anchor-scope: --cr-row` on the card, `anchor-name` on its topic tile; never fixed pixel heights), the wire colour is opaque, and `useWireSnap` nudges the tree (`--snap-x`) and each card (`--snap-y`) by under a device pixel so 1px / 1.5px (2x) lines land on whole pixels inside the list's scroll box. The spine sits 16-24px from the divider at any width (`--gut` 46px in a narrow column, 38px in the compact one). Real-data check: `e2e/conductor-leftovers-real.spec.ts` (COVE_PERF_DATA, LEFTOVER_SHOTS, LEFTOVER_SCALE=1|2). Hollow dots (Stopped, Later, Closed) are opaque inside: a see-through ring let the branch run through it and the elbow read as a dashed box corner (2026-12-03); section labels sit on the spine's straight run, checked by `e2e/conductor-section-spine-real.spec.ts` (COVE_PERF_DATA, SPINE_SHOTS, SPINE_TAG, SPINE_PROJECT). User-visible word is "agent", not "session" (code names unchanged). The sidebar's Conductor section under Routines (`ConductorSection`, `conductor:overview`) opens it via `lib/open-conductor.ts`. Its rows (`ConductorRow`, 2026-11-30, an 80px orchestration summary, not a chat row; each its own card: a soft raised face, hairline and gentle shadow (raised tone in dark), 6px apart, selected = solid face + accent ring, needs you = a quiet amber left edge and tint, `--scc-*` vars in main.css): a 32px `ProjectTile` beside name (600) · muted total and the status line; one status line, the state only (`leadLine`, 2026-12-01: never an agent's title, ticket key or #N): the loudest state first ("Needs you", "2 need you", "Working", "3 working", else "10 waiting"), amber for needs you, then the next counts ("· 1 working") only while they fit whole (the line wraps and shows its first row, so a count never ends in "…"); the overview's `lead` is still sent for older readers but the row ignores it; then the project's agents as a stack of small cards (`AgentStack`, overview `agents`: live agents in the list's order with their topic `icon` (`topicOf`, the same as their cards), at most `STRIP_MAX` 24): 20px cards overlapping by 4 (`STACK`), the first on top, each its `AgentIcon` tint on an opaque face; amber ring = needs you and the only colour, a small pulsing dot = working, a darker edge = Later, faded = done; `stripFit` shows as many as fit, at most 8, then a "+N" chip; hover lifts a card and shows title · #ticket — state; click opens that agent via `openConductor(ws, chatId)` → `cove:conductor-inspect` / `takePendingInspect` in ConductorPanel. The row is a `div role=button` (rectangles are buttons inside): **specs click `.sidebar-conductor-name`**, a click on the row's middle opens an agent. Header: the Conductor mark (`ConductorMark`) and a quiet amber badge "N need you" (number only below 200px, a container query). `ProjectTile` (components/ProjectIcon.tsx + `lib/icon-fit.ts`) makes every project picture the same size and weight: full-bleed pictures fill the tile, a macOS app icon's transparent margin is cropped so its squircle is the tile, a logo on transparency sits inset on a neutral fill. Real-data check: `e2e/conductor-sidebar-real.spec.ts` (COVE_PERF_DATA, SIDEBAR_SHOTS, SIDEBAR_TAG, COVE_APP_OUT for an old build: real rows with one agent made to run, a rectangle click, long names, 0 agents, all needs you, all done, 38 agents, 13 projects, at 244 and 196px, light and dark). Sessions and Main are not in the project's chat list. **An agent's id** (2026-12-01): its ticket key when it has one, else the Conductor's own number (`agentRef`): the key the title starts with, else the one its brief OPENS with ("WD-299: …", "Ticket WD-299", "Jira PROJ-12", "owner/repo#42"; a key only mentioned later is another ticket; `agentKey`), carried as `ConductorSession.key` and on the overview's `lead` / `agents` (`keyOf` in conductor-tools). Shown as ONE pill right after the topic icon everywhere (`AgentRef.tsx` + own `agent-ref.css`: monospaced 11px, a ticket key tinted like its icon, #N neutral grey; every pill in a list one width from its longest id via `refColumn` / `--ar-ch`, so titles line up; tighter in narrow columns): list cards slim and open (the meta line is now msgs · age), the compact column, the opened agent's header, the strip's hover card, escalation cards, receipts, the sidebar lead line and its hover; the phone mirrors it (`AgentRefPill`, `WireConductorSession.ref`). Main names agents the same way: the state block and tool answers say "WD-299 (#142)" (`agentName`, `nameOf`), the prompt pairs the title with that id, and every tool that takes `ticket` also takes `key` ("WD-299"; "#142" too). **Search by id**: `agentMatch` scores the agents search (`orderAgents`) and ⌘K: the number or key exactly ("142", "#142", "WD-299", "wd299", "wd 299") first, then the key's number ("299"), then a key/number prefix, then title/summary/branch words; the phone uses the same scores (`matchScore`, its palette too). **Words are fuzzy** (2026-12-03, "Make it fuzzy"; `shared/agent-fuzzy.ts`, iOS `AgentFuzzy.swift`, both run `shared/fixtures/agent-search.json`, copied to the iOS repo's `SuperAgentTests/Fixtures`): every query word matches the start of a word in any order ("login fix", "stat ic"), 3+ letters also inside a word; one typo from 4 letters, two from 8, never in the first letter, inside a word or in a word with a digit ("beta94" is not beta.93); letters and digits only, so "cmdk" finds Cmd-K, "ipad" iPad, "beta94" beta.94 (words also start at a capital after a small letter and where letters meet digits). Order: id, then title > summary > branch (weakest word), start > inside, exact > typo, then state and activity (`agentSearchScore`; `agentMatch` keeps 4/3/2/1). ⌘K agents and Conductors use the same words (no more scattered-letter matches). The found letters get a soft accent tint in the title (`MatchText.tsx`, `match-text.css`; iOS `AgentFuzzy.highlighted`). Real data: `e2e/conductor-search-real.spec.ts` (COVE_PERF_DATA, SEARCH_SHOTS, SEARCH_PROJECT, SEARCH_BEFORE + COVE_APP_OUT). Tests: `shared/agent-fuzzy.test.ts`, `shared/agent-search.test.ts`, `shared/conductor.test.ts` (agentKey/agentRef/agentName), iOS `AgentSearchTests`. Real-data check: `e2e/conductor-ref-real.spec.ts` (COVE_PERF_DATA, REF_SHOTS, REF_PROJECT, REF_BEFORE + COVE_APP_OUT, REF_DUMP=<file> writes the project's sessions for the iOS harness's CONDUCTOR_STATES).
- **⌘K knows the Conductors** (2026-12-02, "cmd k should also show conductor and agent … support conductor natively"; `shared/palette-conductor.ts` the ranking, `conductorDirectory` / IPC `conductor:directory` in conductor-tools: every Conductor with ALL its agents, closed ones too, no git and no transcript reads for closed ones, ~5 ms for 167 agents; `CommandPalette.tsx` + own `command-palette.css`). Empty box: **Needs you** (every Conductor's, newest first), Recent (agents and Conductors drawn as themselves), **Conductors** (project tile, "Conductor" badge, "1 needs you · 6 waiting"). A query: Conductors / Agents / Results ordered by their best match (an id like WD-79 or #142 beats words, a title substring beats fuzzy letters: "discve" finds "Creators discovery"), then Closed agents, then one "Ask the <project> Conductor" row. Agents and Mains are never listed again as plain chats. An agent row: topic icon (working / needs-you dot), `AgentRef`, title, "Conductor › project", the list's `cd-pill` state. Footer actions for the selected row: ↩ open (agent: `openConductor(ws, chatId)`, as a click on its card), ⌘↩ beside, ⌥↩ its Conductor (`cove:conductor-list` closes an open agent), ⇥ ask mode (a project chip in the field; ↩ sends the text into Main's chat through `cove:send-to-chat`, EasyChat marks it `taken`; ⌫ on an empty box or Esc leaves). Tests: `shared/palette-conductor.test.ts`; real data `e2e/palette-conductor-real.spec.ts` (COVE_PERF_DATA, PAL_SHOTS, PAL_PROJECT, PAL_QUERY, PAL_EXPECT; sends one message to the clone's Main).
- **Removing a Conductor** (2026-12-01, "how do i delete conductor?"; `shared/conductor-remove.ts` the words, `removeConductor` / `restoreConductor` in conductor-store, `conductorRemove` / `conductorRestore` / `conductorRemovePreview` in conductor-tools, `components/RemoveConductor.tsx` + `remove-conductor.css`, `lib/remove-conductor.ts` `askRemoveConductor` → `cove:remove-conductor`). Doors: the sidebar card's right-click and its hover ⋯ (`conductor:card-menu` in index.ts, drawn by ContextMenu; a click-opened menu is anchored under its button through `popupMenu`'s `at`), the Conductor chat card's title ("[project tile] <project> · Conductor ▾", `cd-mainhead` in ChatDesk, `data-testid=crumb-conductor`: Conductor Settings… · Remove Conductor…; 2026-12-01 it moved off the toolbar, which now names the project once like any other; real data `e2e/conductor-mainhead-real.spec.ts`: COVE_PERF_DATA, MAINHEAD_SHOTS, MAINHEAD_TAG, MAINHEAD_BEFORE + COVE_APP_OUT; icon kinds, a long name cut with an ellipsis, the menu, an opened agent), the project's right-click menu, Settings → Conductor → Conductors (`ConductorProjects.tsx`, Open / Remove…), ⌘K "Remove Conductor" (one per project, search only). One sheet: names the project, Stops / Stays, the agents working now (they keep going), Cancel focused, Esc cancels; then an 8 s Undo toast (`REMOVE_UNDO_MS`; main keeps the snapshot 10 min for a late phone Undo). What it does: `workspaces.conductorChatId` cleared, every agent (open and closed) disconnected (tickets and closed marks kept, so Undo is exact), held spawns dropped from the queue (briefs kept), the old Main renamed "Earlier Conductor (Dec 1)" and listed in kv `conductor.formerMains`, Main's process stopped with `stopAgent(…, { quiet: true })`: the owning window takes reason `stopped` as asleep (no "ended in the middle of a reply", no carry-on restart) and the next message wakes it as a plain chat without Conductor tools. Running agents' processes are not touched. Nothing is deleted: chats, worktrees, branches stay. Starting again makes a fresh Main; a former Main is never adopted as an agent (`enableFresh`, the start sheet filters `conductor:former-mains`); `conductorRestore` after that answers false. Phone: companion `conductor: 10` (`conductor.removePreview` / `.remove` / `.restore`). Tests: `main/conductor-store.test.ts` (removing a Conductor), `shared/conductor-remove.test.ts`, iOS `ConductorRemoveTests`; real data `e2e/conductor-remove-real.spec.ts` (COVE_PERF_DATA, REMOVE_SHOTS, REMOVE_PROJECT, REMOVE_DUMP=<file> writes the project's agents with two running for iOS `RemoveConductorUITests` via CONDUCTOR_STATES; a stand-in claude with a heartbeat per process proves Main stops and the agents keep running, then Undo, Settings, ⌘K, start-again).
- **Ready to check is the Conductor's queue, not the person's** (2026-12-18, "dont ask user to check unless user is really needed. conductor should default to be the one who is checking it"; the picture: 40 agents in Ready to check). `shared/ready-check.ts` the rules, `readyCheckSweep` / `recordCheckResult` + tool `conductor_check_result` in conductor-tools, watcher dep `readyChecks` (conductor-watches step 2d, every tick, also for projects quiet since launch, never while Main works or the person types). A Ready agent (saved by the agent, not working, last reply with nothing after it): a gap only a person can close (`personPart`: a REAL device, a sign-in / credentials, a payment; stricter than `DEVICE_ONLY`, real reports in the test) becomes a Conductor mark "Waiting · Your part: …" with the agent's words as the note; everything else, a land / release go included, is handed to Main a few at a time (`pickReadyBatch`: at most 3 in flight, oldest first, reports older than 10 min (the finish report covers fresh ones), one batch per 10 min, `COVE_E2E_READY_EVERY_MS` in tests; kv `conductor.readyChecks:<ws>`) as "[Superagent] Check these N agents yourself now…" (`readyCheckText`, `READY_CHECK_HOW`: screenshots, conductor_verify / conductor_check, a reviewer). Main settles each with `conductor_check_result`: pass = Done as the agent's own state (closes by the sweep once on main) or, with commits off main, the mark "Your go to land it: checked, N commits off main on <branch>" (`passOutcome`); fail = mark "sent back: the check failed" and `failedCheckText` sent through `sendRouted`. A settled report is never handed over again. Workers get `SELF_VERIFY_RULE` (verify before reporting, READY TO CHECK only for a device / sign-in / payment / go) and the status-line rule says so; Main's prompt, PICK_UP_RULE and CHECK_BEFORE_REPORTING say Ready is theirs to check, never relayed. Tests `shared/ready-check.test.ts`; real data `e2e/ready-check-real.spec.ts` (COVE_PERF_DATA a clone, RCHECK_SHOTS, RCHECK_PROJECT=opencrew: 41 Ready → batch of 3, pass / fail / your go, next batch fills only the room left).
- **State order everywhere** (2026-12-17, "make no sense that ready to check goes all the way to the bottom"): Needs you, Ready to check, Working, Later, Waiting, Done, Stopped, Closed. One table, `STATE_RANK` / `STATE_ORDER` in `shared/agent-groups.ts`, used by `orderAgents`, `groupSessions` (fleet strip), ⌘K and the sidebar/phone stack (`STRIP_ORDER`). Ready to check also sits above custom groups. The "2 working · 1 needs you" count line keeps its own order. Real data `e2e/conductor-ready-order-real.spec.ts` (COVE_PERF_DATA, READY_SHOTS, READY_PROJECT).
- **Custom groups in the agents list** (2026-12-01; `shared/agent-groups.ts` the rules, `groupsOf` / `changeGroups` / `parseGroupAction` in conductor-tools, `components/AgentGroupMenu.tsx` + `agent-groups.css`). Besides the state groups, agents can share a group with a short name and an optional topic icon ("Waiting on Apple", "Beta.89 follow-ups"). Main's `conductor_group` tool (create / add / remove / rename / delete / list; agents by #N or key) is told to use it sparingly (3+ agents sharing a release, an outside blocker, a device, an epic; `JUDGEMENT_PROMPT` "Groups") and to dissolve its own; the state block lists the groups (`describeGroups`, "all done: dissolve it"). A group the person made is theirs: the Conductor may add to it, never rename, delete or take agents out (`applyGroupAction` refuses). By hand: right-click a card → Move to group / New group… / Remove from …; drag a card (its `.cr-open`) onto a group header (or a state header: out of its group); the header's ⋯ (or right-click, double-click to rename) → Rename… / Delete group. An agent is in one group at most; empty groups go; a Conductor group whose agents are all closed is dissolved on read (`pruneGroups`). List order (`orderAgents(…, groups)`): Needs you always first (a member there shows "In <group>"), then Ready to check, then the groups oldest first (inside: state order, then newest activity), then the states; a slim member's pill says its state word. Search, filters and the compact column (custom labels only) follow the same order; the fleet strip stays by state. Saved per project in kv `conductor.groups:<ws>`; `ConductorState.groups` + `ConductorSession.group`; phone: companion `conductor: 11`, `conductor.group` RPC. Tests: `shared/agent-groups.test.ts`; real data `e2e/conductor-groups-real.spec.ts` (COVE_PERF_DATA on a clone it may write, GROUPS_SHOTS, GROUPS_PROJECT; real tool over HTTP, right-click, drag, rename, Conductor refused on the person's group, reload).
- **The person orders the Conductors** (2026-12-01; `shared/conductor-order.ts` the rules, `components/conductor-reorder.ts` the drag, own `conductor-reorder.css`). Drag a sidebar Conductor card (pointer events, mouse and trackpad alike; under 4px of travel (`DRAG_AFTER`) it stays a click, and the click after a drag is swallowed): the card lifts and follows, the others slide aside, a dashed slot shows where it lands, the sidebar scrolls near its edges, Esc puts it back. ⌃⌥⌘↑/↓ (Go → Move Conductor Up / Down) moves the focused card, else the project on screen (`moveConductor` in lib/app-shortcuts.ts; the sidebar slides it via `cove:conductor-order`). Saved per user in kv `conductor.order` (`conductor:reorder` → `setConductorOrder`); `conductorOverview` returns rows in that order, a Conductor started since goes last. So the order drives the sidebar, ⌥⌘↑/↓, ⌘1–9 (`numberedTargets`: the Conductors in order, then the projects without one) and the phone (`conductor.overview`; iOS keeps the Mac's order, sorting by needs-you only rows it read from its chat list). Tests: `shared/conductor-order.test.ts`; real data `e2e/conductor-reorder-real.spec.ts` (COVE_PERF_DATA, REORDER_SHOTS: click vs drag, Esc, keys, ⌘1, ⌥⌘↓, auto-scroll, restart, light/dark frames).
- **Slash commands in the Conductor's box** (2026-12-05: the person typed /compact and Main, which saw it behind its state block, answered "a built-in command, type it yourself"; `shared/conductor-slash.ts` the one parser). `/compact [instructions]` is real: `sendToAgent` sends a leading /compact bare (`isBareCompact`: no state block, recap or quote in front, or the CLI takes it as text), the CLI compacts, and its `compact_boundary` (`compact_metadata.pre_tokens/post_tokens`) becomes `agentBus` `compacted` → `afterCompact` in conductor-tools: the next state block goes whole (sentState / seenDone dropped, so notes, promises, the agent list, to-dos are all there again) and one quiet line "Compacted: kept notes, open promises and the agent list (context 59k → 14k tokens)" (`chat:notice` + phone notice). EasyChat: Enter on a whole command sends it (the "/" menu used to take the first Enter); mid-turn it waits for the turn end (`compactQueued`); a manual compact's `result` (no reply, the last turn's `duration_api_ms`) ends the turn through `compactTurnRef`, never "never asked" (stuck working) or the empty-turn retry (a second /compact). /help, /clear and the other built-ins get a short true line, never sent to the model (window: `submit`; phone: `sendToChat` in companion/rpc.ts, which also queues a mid-turn /compact). iOS sends through `chat.send`, so it needs nothing of its own. Tests: `shared/conductor-slash.test.ts`; real data, real Claude `e2e/conductor-compact-real.spec.ts` (COVE_PERF_DATA, CLAUDE_LIVE=1, COMPACT_SHOTS: a note saved with conductor_remember is answered after /compact).
- Main's memory: `conductor_memory` table (`remember`/`recall`/`forget`/`memoryIndex` in conductor-store), tools `conductor_remember/recall/forget`, and Superagent's own record of each session (`recordSession`: task, branch, files, latest) on spawn and every finished turn. Every message to Main gets `conductorTurnPrefix` (state, git, to-dos, memory index, entries matching the message) through `setTurnPrefixProbe` in agent.ts: for the agent only, never the transcript. **The block is `buildStateBlock` in `shared/conductor-state-block.ts`** (token audit 2026-12-01, `.superagent/token-audit/REPORT.md`: 15 KB a message, 87 % repeated, and every copy stays in Main's conversation, so old blocks were ~half of Main's 470k-token context). Always whole: every open agent (state, branch, hand note, ask), the Mac's lines, promises, watches, the 8 newest decisions. Each memory entry once (`matchMemory`: 2+ shared words or one in the key; agents' own session records only for agents not in the list, as their title); the last 4 pictures; a Done agent Main already saw whole is one line (`shortDone` in buildManifest, keyed on state + summary); Long queue / Piled are one line each. To-dos, the memory index and the pictures say "unchanged since your last message" when identical, with a full copy every `REFRESH_EVERY` (6) messages / `REFRESH_MS` (15 min) or a new claude session (per-chat `sentState` in conductor-tools). The session list is NOT in Main's system prompt any more (a changed system prompt re-wrote the whole cached context on every restart). Follow-ups to a worker whose brief has the status-line and ask rules get `RULES_REMINDER` instead (`guardDelegation`'s `target`). Tests: `shared/conductor-state-block.test.ts` (17 agents, ask, hand note, promises, watches, decisions on every message); opt-in replay on a real Main transcript `shared/conductor-state-block-real.test.ts` (TOKEN_AUDIT_JSONL, TOKEN_AUDIT_OUT, TOKEN_AUDIT_BLOCKS): rebuilds every block, compares the routing facts, measures before/after.
- ⌃⌘S (default; rebindable in Settings → Keyboard, stored per Mac in kv `app.sidebarKey`, applied live by rebuilding the menu: `main/sidebar-key.ts`, `shared/shortcuts.ts`) toggles the sidebar through the View menu item; ⌘\ stays as a hidden second item. ⌘\ was the first binding but is 1Password's system-wide hotkey, which beats any app's accelerator. Menu accelerators work while a native view has focus; a renderer keydown does not. Tooltips read the binding via `useSidebarKey`.
- A card opens `SessionInspector`: on top the header card (tile, title, status pill, key/#, "Agent N of M · reporting to Conductor"), a wire from the root dot that takes the cue pulse, and the top row ‹ Agents · fleet strip · "Open as full chat" icon (`AgentFleet.tsx`, `lib/agent-fleet.ts`, own `agent-open.css`). The header is two calm lines (redesigned 2026-12-01): line one is ‹ All agents on the left and the "Open as full chat" icon on the right (`.oa-head-row`); line two is the strip, the agents grouped like the list (Needs you · Working · Later · Waiting · Done), each group a small quiet label "Working 2" (Needs you alone amber; it opens the list on that filter) and its agents as chips of one size: topic icon + the ticket key / #N pill (`AgentRef`, one width per strip from its longest id, capped at 6ch), a dot on the icon's corner only for Needs you (amber) and Working (pulsing), Done chips a little faded, the open agent the one softly filled, ringed chip. The row never wraps: it scrolls sideways (trackpad, wheel, ←/→ between its buttons), fades mark a hidden end, and a "+N" shows only for chips really past the right edge (`chipsPast`; a click scrolls on); the open agent is kept in view (`scrollToShow`, lib/agent-fleet.ts, unit-tested). The root dot is centred on Back. A chip's tooltip always leads with its state ("Working · ~78% done", "Open now" on the open one). Real-data check: `e2e/conductor-strip-real.spec.ts` (COVE_PERF_DATA, STRIP_SHOTS, STRIP_MIN, COVE_APP_OUT for a before build placed inside `app/`; crops the whole header with the card; logs the row's widths); ⌘[ / ⌘] and Option+arrows switch agents. **Below it is the agent's REAL chat**: the inspector only draws a slot (`oa-chat-slot`) and puts its rect in the store (`dock`, `setDock`); WorkspaceView's keyed desk list renders that chat's own `ChatDesk` with `dock` (absolute over the slot, no toolbar, no panes), so its mounted EasyChat (steps grouping, images and viewer, ask options, approvals, paste, dictation, stop, copy…) is the same one a normal chat uses and is never mounted twice. Keys go to it after a click inside it (`dock.focused`), else to Main. The last three docked agents stay mounted like recent chats (switching must not stop a session). Its page/simulator are not shown docked: use Open as full chat. e2e: `conductor-open-agent.spec.ts`, `conductor-open-agent-chat.spec.ts` (the feature-parity checklist), opt-in real data `conductor-open-agent-real.spec.ts` (COVE_PERF_DATA, OPENAGENT_SHOTS). The routing pill (Confirm / Auto) is in Main's composer (`RoutingPill` in EasyChat); Main's routing calls show as receipts with Move ▾ (`MoveMenu`, portaled above the message list).
- **Verifies work** (`shared/conductor-review.ts` the rules, `conductor_review` tool + `startReview` / `handleReviewTurn` / `considerCombined` in conductor-tools). Main starts an independent REVIEWER: its own worktree (new branch `review-…` cut from the author's branch, or from current origin/main for `target:'main'`), a brief Main writes (the person's words, the author's claims, criteria, how to verify) wrapped in the standing rules (`reviewerBrief`: typecheck/tests, build the real production app, LOOK at screens with screenshots, light AND dark for UI, read risky diff, check conflicts with recent pushes; never edits the author's code; ends `VERDICT: pass | pass with notes | fail`, SUMMARY, FINDINGS). It is a normal session row (`chats.conductorReviewOf` = author chat id or 'main'). Automatic, no asking: before a landing proposal (`considerLanding` sends Main a `[Superagent]` "call conductor_review" once per state of the work; `landingAdvice` refuses to propose while a review is needed, running, failed or unclear, and puts the verdict in the proposal after a pass), after 2+ agents touched the same files or a shared stylesheet/schema (`combinedDecision`, `considerCombined`, a check of main), and UI changes get light+dark screenshots. Trivial changes (copy, comments, tests only) are skipped and the proposal says so. Caps (`MAX_REVIEWS` 2): one review, one re-review after fixes, never a reviewer of a reviewer. Verdict routing (`verdictMessage`): pass → Main continues; fail → findings to the author (same topic), then one re-review, or a fixer agent if the author is gone; never lands on a fail. State is `chats.conductorReview` (JSON `ReviewInfo`; for a check of main it sits on the reviewer's own row), shown as `ReviewChip` (reviewing / verified / needs fixes; its CSS is `review-chip.css`) on the row and in the receipt, carried as optional `ConductorSession.review` and `reviewing` / `needsFixes` on the overview (companion `conductor: 3`; older phones ignore them). A pending review is a promise (written by the tool, closed when the verdict is delivered). Tests: `shared/conductor-review.test.ts`, `e2e/conductor-review.spec.ts` (stand-in claude returning fail then pass).

- **Notices are not the person.** Everything Superagent itself says to an agent through the Conductor's `send` (`[Superagent] …` to Main, `[Conductor] …` nudges to a worker) goes `askFromDot(…, 'superagent')` → `sendToAgent` origin `source: 'superagent'` → the `user` event (`WireEventData.source`, optional, so old phones ignore it) → saved as `{source:'superagent', system:true}` in the transcript → `SystemNoticeRow` (`components/SystemNotice.tsx`, own `system-notice.css`). `shared/system-notice.ts` (`isSystemNotice`, `describeNotice`) reads the kinds and is also the fallback for old transcripts by prefix. Add a new kind there when a new `[Superagent]` message is added; keep the prefix and quoted title / `(#n)` shape. e2e: `conductor-notices.spec.ts`.
- **What a notice LOOKS like** (2026-12-01: the phone showed a whole heartbeat prompt, "…Say nothing to the person unless something changed for them.", as a big grey paragraph, then Main's "Nothing new for you…" bubble). `shared/quiet-turns.ts`: the model still gets the whole text; the chat draws one short quiet line in the Conductor's voice (`noticeLine`: "Let me check on the agents…", "Checking on #142…", "#212 finished, let me look", "Moving #207 to another account"), never the instruction, the list of waiting agents or the load, and no Details. Wake-ups (heartbeat, watch, promise reminder; `isWakeNotice`) end in "…". Main answers one with exactly `[quiet]` when nothing changed for the person (heartbeat text, promise reminder, "Less noise" rule in `JUDGEMENT_PROMPT`); `quietPlan` then folds the whole turn into "Checked on the agents at 23:56, nothing new" (also an older "Nothing new…" reply, `NOTHING_NEW`), a run of quiet checks into one line "(3 checks since 22:40)", and a running check shows only its line. A turn stops at its end (`endsTurn`: the reply carrying tokens), so a line the app writes later is not its answer. `[quiet]` is never drawn anywhere (also while streaming). Applied in EasyChat (`quietItems` before `toRows`, sets `msg.noticeLine`), on the way to the phone (`PhoneQuiet` in companion/session.ts `send`: a notice goes as a `notice` with its line, a quiet reply and a check's steps as kind `hidden`, never dropped because the phone reads a missing seq as a gap; deltas of a check are held), the phone's done push (`wakeTurn` in companion/index.ts) and its chat-list preview (`lastChatPreview` → `lastVisibleText`). The phone mirrors it (`QuietTurns.swift`: raw notices from an older Mac or its cache, the fold, "[qu" in the stream). Tests: `shared/quiet-turns.test.ts` (the real 2026-11-30 heartbeat), iOS `QuietTurnsTests`; real data `e2e/conductor-quiet-real.spec.ts` (COVE_PERF_DATA, QUIET_SHOTS, QUIET_TAG, QUIET_BEFORE + COVE_APP_OUT), iOS `QuietTurnsUITests` (CONDUCTOR_EVENTS = Main's events as the Mac sends them, SHOTS_DIR).
- **Your person's rules** (2026-12-01; `shared/conductor-rules.ts` the rules, `main/conductor-rules.ts` the `conductor_rules` table with no Electron, `components/ConductorRules.tsx` + `conductor-rules.css` in Settings → Conductor, which also holds the finished-agents cleanup moved from Advanced). Short plain-language rules, global (`scope` '') or per project (project wins on conflict); on/off, order, soft delete for Undo (purged after a day), `source` person / conductor / phone. They go FIRST in Main's system prompt (`rulesSection` via the probe in conductor-tools; no ids or dates, so the same rules give the same prompt and the cache holds), always followed by `SAFETY_FLOOR` (asks before releases, deploys, merges, destructive steps, mail, tickets; a rule can never waive them, `touchesSafety` flags one that reads that way). A change while Main's process runs reaches it through the state block (`rulesDrift`: the probe records what each Main started with; `rules` section of `buildStateBlock`, whole once then one line) until its next start. Tools `conductor_rules_list/add/update/remove` (only global + its own project's rules; added only on the person's word; a passing preference gets one "Save as a rule?" ask, never an auto-add); receipts read "Saved a rule" etc. (`toolLabel` in EasyChat). IPC `conductor:rules` / `conductor:rule-action`, live `conductor:rules-changed`; phone `conductor.rules` (Conductor level 7). Tests: `main/conductor-rules.test.ts`; e2e `e2e/conductor-rules.spec.ts` (a stand-in model calls the real tools over MCP; real data with COVE_PERF_DATA + RULES_SHOTS).
- **Wakes itself up** (`shared/conductor-watch.ts` the rules, `main/conductor-watches.ts` the timer with no Electron, wired in `watchConductor` via `startWatcher`). Main only runs when a message arrives; on 2026-11-29 four agents waited "for the load to drop below 30", it fell to 13 and nothing moved until the person asked "status?". Three parts, one 30 s tick in the main process, no LLM: (1) `conductor_watch` / `conductor_cancel_watch`: conditions load_below, idle (#N for M min), on_main (#N's commits), all_idle, time ("21:00", "in 20 min"); one-shot unless `repeat`; stored in the `conductor_watches` table; in the state block next to promises (`describeWatches`), never in the agents list (its "⏱ waiting for:" rows were removed 2026-11-30 as bookkeeping the person does not need; `conductor:cancel-watch` IPC stays); firing sends `[Superagent] Watch "…" fired: …`. (2) Heartbeat: open promises or agents in Waiting and 10 quiet minutes (no turn end, no message) → one `[Superagent] heartbeat: …` with what each waits on and the load; again only when that list changes (`heartbeatSig`, load left out). (3) Build-slot queue: agents whose state says they wait on the load / a build slot (`waitsOnLoad`) are sent `[Superagent] The Mac is free now (load N): go ahead…` oldest first, one at a time, one per tick, up to the gate's slots at once (`stepSlotQueue` `max`), whenever the Mac is not busy (`slotOpen`; `SLOT_LOAD_BELOW` 30 is only a fallback). Nothing wakes Main while its turn runs or the person typed a draft in the last 2 min (`setTypingProbe` from index.ts). Notice kinds `watch` / `heartbeat` / `resume` in system-notice.ts. The load and the gate are conductor-load's (#141): `loadSample` (test stand-in `COVE_E2E_LOAD`), `isBusy` (the gate itself caps e2e and iOS builds); its load lines stay the only ones in the panel. Test-only: `COVE_E2E_WATCH_MS` (tick). Tests: `shared/conductor-watch.test.ts`, `main/conductor-watches.test.ts`, `e2e/conductor-watch-wake.spec.ts` (WATCH_SHOTS=1 saves light/dark to `.superagent/keep/conductor-watch`).
- **Long-running work is supervised by the clock** (2026-12-11, "the conductor doesnt do its job": #243 mailed 984 people one mail every 2-3 minutes; the send died at 01:55 and nothing said so until the person asked at 08:45). Findings from a data_copy: the network was down ~2 h (three of #243's turns, the stall watcher's two "[Conductor] Continue" nudges and the "Still waiting on…?" ping all ended "API Error: Can't reach the API server (ENOTFOUND)"), which used up the 3-resume cap and the 30 min window; the heartbeat sends once per unchanged list and never again; and every other check was driven by an event (turn end, message), so with no events nothing looked. Four parts. (1) **Supervision** (`shared/supervision.ts` the rules, step 2b of `tickOne` in `main/conductor-watches.ts`, no LLM): an agent that is idle with unfinished work (state Waiting/Stopped with a promise or an open wait about it, or its last turn failed; never working, closed, asking, hand-marked, stopped by the person, held, Done, or waiting on the person / CI / deploy / review) and quiet for 4x the median gap between its own recent turn ends (clamped 10-45 min, 20 when unknown, 15+ with a live background task) wakes Main with ONE `[Superagent] stalled: …` listing every such agent (silence, its usual rhythm, what it waits on, whether it was the network, its last words) and telling it to inspect, restart or send on, and tell the person in one line, else `[quiet]`. Again at 2x, 4x, then every 2 h, until 24 h; the count starts over at its next turn end; marked told only when the send went (Main's own turn fails while offline). Notice kind `stalled-work` (system-notice.ts; a wake-up, so quiet turns fold). (2) **A network outage is not a stall** (`shared/network-failure.ts`, `endedOnNetwork` in `shared/conductor-stall.ts`, `main/conductor-stall.ts`): such a turn is retried after 2, 4, 8, then every 10 min for 12 h, never counts as a resume or a strike, waits while `apiReachable` (DNS lookup of api.anthropic.com; `COVE_E2E_OFFLINE=1` stand-in) says offline, and never gives up. (3) **The heartbeat repeats** an unchanged list after 30 min, 1 h, 2 h, then every 4 h (`heartbeatRepeatAfter`), telling Main to check by evidence. (4) **Wake catch-up**: `powerMonitor 'resume'` (index.ts) calls `catchUpAfterWake` (stall `recheckNetwork` + `watcher.catchUp`), and a gap over 3 min between 30 s ticks (`wakeGapMs`) counts as a sleep too: the heartbeat starts over and agents get `WAKE_GRACE_MS` 90 s (also after launch) to report before Main hears they are quiet. Tests: `shared/supervision.test.ts` (the real #243 rhythm), `main/conductor-watches.test.ts` ("supervision", heartbeat repeat), `main/conductor-stall.test.ts` ("a network outage is not a stall"); real data `e2e/conductor-supervise-real.spec.ts` (COVE_PERF_DATA cloned with cp -c and rewound 7 h, SUP_SHOTS, SUP_PROJECT, SUP_TICKET; a stand-in Main only logs and answers, it does not call tools).
- **Keep going until done** (2026-12-11, "Do we have persistent run feature?"; `shared/keep-until-done.ts` the rules, `main/keep-until-done.ts` the watcher, no Electron; wired in `watchConductor`). A per-agent switch (`chats.keepUntilDone` + `keepRunCount` / `keepRunStartedAt` / `keepRunNote`): while on, an agent whose turn ends without DONE is sent `[Conductor] Keep going until the task is done…` (stall, cut or failed turn, a limit after the account switch's 20 s window, "want me to continue?", "next I will…", a lost process, and after a restart: `sweepKeepUntilDone` 8 s staggered after `resumeFromSnapshot`; `restartVerdict` ignores the 3-resume cap and nudges-off for it). It never gets past an ask block, NEEDS YOU, a permission, a release / deploy / merge / mail / ticket go (`waitsForGo`), nor DONE / READY TO CHECK; Stop turns the switch off (`turnOff`), the person's message starts a new run (count, clock, note). Backoff 3 s, 3 s, 15 s doubling to 10 min (`backoffMs`, doubled again per continue that got nowhere); ceiling 50 continues or 12 h, then the card says so (amber chip, `keepRunNote`). It waits (a look a minute, never a spin) while `macIsLoaded()` / no `roomFor`; network outages back off 2, 4, 8, 10 min and do not count. The old keeper (6 nudges) and stall watcher (3 resumes) leave an agent with the switch alone (`persisting`, `keepOff || keepUntilDone` in `stallFacts`). Where: ⋯ state menu (card, hover bar) "Keep going until done" item, the opened agent's header (`oa-keep`), the `KeepChip` ("keeps going · N"; just the arrow and N in the narrow column), IPC `conductor:set-keep-until-done`, MCP `conductor_keep_going_until_done` and `keep_going_until_done` on `conductor_spawn_session` / `conductor_send_to_session`; `ConductorSession.keepUntilDone/keepRunCount/keepRunNote` ride the phone's `conductor.get` as they are (no phone control yet). Tests `shared/keep-until-done.test.ts` (the real 68 turns of `stall-turns-2026-11-30.json`), `main/keep-until-done.test.ts`, `e2e/keep-until-done.spec.ts` (COVE_E2E_KEEP_SCALE shrinks the pauses); real data `e2e/keep-until-done-real.spec.ts` (COVE_PERF_DATA a CLONE, KEEP_SHOTS, KEEP_PROJECT; the pictures are in `.superagent/keep-going/`).
- **Agents resume after a restart** (2026-11-30; `shared/restart-resume.ts` the rule, `main/restart-resume.ts` the note and the resumer, wired in index.ts; replaces the update-only `update-resume.ts`). While the app runs, the chats with a turn running are written to kv `restartResume.running` (on every turn start/end, debounced 1 s, and a 30 s heartbeat) with `needsPerson` (open permission) and `stopped` (Stop a moment ago). Any quit freezes it in `will-quit` BEFORE `killAllAgents` (`recordInterrupted`; the updater and Compact call it first, a second call is a no-op); a crash or force quit leaves the last heartbeat (`clean: false`) = "was generating with no end record". On start `takeInterrupted` reads it once (also an older build's `resumeAfterUpdate` note), and 8 s later `resumeFromSnapshot` picks (`pickRestartResumes`): never gone, closed, already working, stopped by the person, an open permission or ask block, a hand mark (Later, Finished, Not finished), keep-going off, or 3 automatic resumes since the person last wrote (kv `restartResume.counts`, cleared by a person's message; also fed into the stall watcher's run via `noteResume`, so the cap is shared); nothing older than 12 h. Picked chats go one at a time, `RESTART_STAGGER_MS` 8 s apart, each waiting while `macIsLoaded()` (at most 3 min), judged again right before its send, through `resumeAfterRestart` (the stall send: `askFromDot` … `'superagent'`, account picked like any send). Words: `restartMessage` (`[Conductor] Continue from where you stopped: Superagent restarted…` for Conductor agents with the status-line rule, `[Superagent] …` for plain chats); `describeNotice` shows "Superagent restarted: resumed it where it stopped". Cards: queued or just sent = Working · resuming (`StateInput.resuming`, `restartPending`), no banner. Decisions are in `agents.log` (`restart-resume`). Tests: `shared/restart-resume.test.ts`, `main/restart-resume.test.ts`, `e2e/restart-resume.spec.ts` (quit mid-turn, SIGKILL mid-turn, Later and Done left alone, the legacy note); real data `e2e/restart-resume-real.spec.ts` (COVE_PERF_DATA, RESTART_SHOTS, RESTART_PROJECT).
- **Superagent routes spawns itself** (2026-12-07, "sometimes its clearly the same session but it creates a new agent instead"). Before `conductor_spawn_session` makes an agent, `routeFirst` in conductor-tools runs `matchRoute` (`shared/route-match.ts`, pure) over the project's agents (open, finished in the last `RECENT_MS` = 24 h; a ticket key matches any agent, closed too). Signals: the same ticket key (title's leading keys, the brief's opening key, or keys the person typed, "wd 431 and 434" — only when the spawn carries that number), the person quoting a message about exactly ONE agent (a quote naming several is a summary; a question proposing a new agent is context), their screenshot (OCR by `main/screen-text.ts`, Apple Vision through JXA, local, cached) showing exactly one agent while they say it is still wrong, a short complaint ("still", "again", "doesnt work", "fuck you") right after Main's message about one agent, and title overlap (words most agents share, `commonWords`, never count; versions apart, "beta.82" vs "beta.80", are two jobs; release / post titles never match strongly). Which message a spawn serves: `servedMessage` over the person's messages since Main's last turn end (`pendingPersonMessages`), the one the brief quotes (one turn carried "whats this?" + a screenshot and "create a ticket for this" quoting #169: the screenshot's spawn must not follow the quote). Verdicts: **strong** (one ticket owner, one quoted agent, one screenshot agent, the same title) → `sendRouted` (the body of conductor_send_to_session: guard, held on a full Mac, reopen if finished) and the result reads "Sent to X. This went to X instead of starting a new agent: <why>"; **weak** → `Not started: this may belong to …` with up to 3 candidates and why, Main sends there or spawns again with `newTopic` (a one-line reason; never overrides a ticket key); a re-spawn for the same person message within 10 min under another title (`routeRefusals`) is still refused without `newTopic`; **piled** (owner has `PILE_SPLIT`+ requests) → a new agent with a note; an independent reviewer is new on purpose but needs `newTopic`. The check never blocks a spawn by failing (any error → spawn as before). Receipts: `isRedirectResult` (shared/routing-outcome.ts) marks the call `redirected`, EasyChat and `legacy-routing` draw it as "↳ Sent to" and `collapseReceipts` does not count it as a new agent. The routing checklist in `conductorPrompt` is owner-first ("More sessions are for genuinely different topics only"; it no longer says "the bias is toward MORE sessions"), and `WORKING_RULES_PROMPT` / `capacityReceipt` say the same. Audit on a data_copy (5 Conductors, 397 spawns that made an agent): 16 clear follow-ups had become new agents (+2 where the old ticket guard refused and Main dropped the key and spawned again 10 s later); now 4 redirect, 35 (9%) are refused for a decision with the owner among the candidates, 358 unchanged. Scripts `.superagent/routing-audit/` (extract.py, fixture.py). Tests: `shared/route-match.test.ts`, `shared/route-match-replay.test.ts` (22 real cases, scrubbed, `fixtures/route-misroutes-2026-12-07.json`), opt-in `route-match-real.test.ts` (ROUTE_AUDIT_JSON, ROUTE_AUDIT_OUT), `conductor-receipts.test.ts`, `legacy-routing.test.ts`; e2e `conductor-route-match.spec.ts` (stand-in Main holds its turn on HOLDTURN: ticket typed by the person → sent, closed owner reopened, close title refused, renamed re-spawn refused, `newTopic` starts it). `conductor-keepgoing.spec.ts`'s card-hover step was already failing on origin/main before this.
- **A held spawn starts in place, one task one receipt, combined checks on real overlap** (2026-12-02, MOFF: #166 was held, so Main spawned #167 with "(Start the held brief for #166 now…)", sent it "Ignore the previous line. Here is your full task…" and closed #166; and "A few agents changed the same files" fired for two branches that only both merged 57124b5 from origin/screener). `shared/held-spawn.ts`: `conductor_spawn_session` whose brief is a stub naming a held #N (`startHeldRef`), or whose title / brief matches a held agent (`matchHeld`, `sameBrief`), promotes that agent (`promoteHeld` in conductor-tools: with `now` it releases it, else answers "Queued: no new session started…"; a fuller brief replaces the held one); a stub for an agent not held is refused. New tool `conductor_start_held` (sessionRef). Every Queued answer ends with `startHeldHint` (how to start it, never a twin); `HELD_SPAWN_RULE` is in `WORKING_RULES_PROMPT`. Receipts: `collapseReceipts` in lib/conductor-receipts.ts groups one turn's shown routing calls that name the same agent (joined by a spawn of the same title) and, when the group has a spawn, shows ONE "Started" line for the agent left with the real brief (`receiptBrief`: never a stub, no "Ignore the previous line" preamble); a receipt never shows a stub brief. Combined check: `ownEdits` (session-git) reads each agent's non-merge commits (keyed by author time + email + subject) and uncommitted files; `ownFilesOf` drops commits that sit in two or more agents' branches, so only files agents changed themselves count, and agents with no commits or diff count nothing. Tests: `shared/held-spawn.test.ts` (real stub in `fixtures/held-twin-moff-2026-12-02.json`, guest name scrubbed), `conductor-receipts.test.ts`, `conductor-review.test.ts`, `session-git.test.ts` (two branches merging one); e2e `conductor-held-promote.spec.ts` (busy-Mac fake load: held, same spawn again, the MOFF twin with now:true → #101 itself, brief sent once, stale stub refused, `conductor_start_held`); real data `conductor-held-receipts-real.spec.ts` (COVE_PERF_DATA, HELD_SHOTS, HELD_TAG, HELD_BEFORE + COVE_APP_OUT; quiet-launch; 4 receipts before, 1 after).
- **Smarter Conductor** (2026-11-30, from one day of real failures). (1) **Stalled agents resume themselves** (`shared/conductor-stall.ts` the rules, `main/conductor-stall.ts` the timers, wired in `watchConductor` via `stallFacts`): a worker whose turn ended cut short (a failed turn, open items on its own task list (`progress.openTasks`), a last line saying what it was about to do (`endsMidWork`, `endsOnOwnNextStep`), or a wait on its OWN install/build/tests (`ownWorkWait`, also a `WAITING ON` line) with nothing of it running) and with nothing it waits on (no approval/ask, no background task, not held, no hand mark, keep-going on, not stopped by the person: `stoppedRecently` now also counts the window's Stop via `agentBus` `interrupted`) gets `[Conductor] Continue from where you stopped: <why>…` after `STALL_AFTER_MS` (60 s); after a usage-limit stop it waits `LIMIT_GRACE_MS` (20 s) for the account switch (#184: `carryOnAfterLimit` / `checkMovedOffLimit`) and steps in only if nothing started, never when every account is out (`resumeAtFor`) or in Ask mode. Only turns that ended in this run and within 30 min; capped at 3 per run (reset by a message from the person or Main), stops after 2 resumed turns that did nothing, then a quiet "Stopped: …" note on the card, never a message to Main. Counts in the "nudged N×" chip; the notice reads "resumed it after it stalled". Replays: `shared/fixtures/stall-turns-2026-11-30.json` (68 real turn ends: the stalls resumed, finished answers left alone, the owner's pause respected). (2) **The send/spawn guard matches requests, not words** (`shared/conductor-guard.ts`): a verb aimed at the act in an instruction position (`LEAD`: sentence/clause start or after then/and/please/to/so…), with quoted text, code, URLs and negated clauses ("no release", "ask before deploying") removed first; "push to main", "-c release", "release card", "release its build slots", "a merge to main" (noun) pass. A refusal names the phrase (`refusalText`: `Not sent: "release beta.84" reads as asking…`). The person's last six messages (from a 400-event tail) grant per kind (`personAsked`; a release also grants the merge). Replays: `shared/fixtures/guard-refusals-2026-11-30.json` (the 40 refusals of that day, trimmed and scrubbed; the whole briefs are only in `.superagent/keep/conductor-smarter/guard-refusals-full.json`, test skipped without it). (3) **Stale reminders close themselves, silently** (`staleWatch` / `promiseOf` / `supersededBy` / `promiseSuperseded` / `promiseReminderDue` in shared/conductor-watch.ts; `conductor_closed_promises` table, `recordClosedPromise`, `retireWatchesFor` in main/conductor-watches.ts; `closePromiseQuietly` in conductor-tools): a watch whose agents are all closed, or whose words match (subject-word overlap) a promise that was closed, is dropped before it can fire; a new watch replaces the older one of the same kind on the same agents; a promise waiting only on closed agents is closed; the "just finished a turn, you promised…" reminder goes only on a turn that says where it stands, once per promise and state (it went 20 times for one agent re-running tests). Test: `main/conductor-stale.test.ts` (the real TestFlight 229 promise and watches). (4) **Judgement** in the prompt (`JUDGEMENT_PROMPT` in shared/conductor.ts: warm agents but no piling, no fixed number working (the Mac decides), never ask what it can decide, relay ask blocks word for word, "status?" as one line per agent from the state block, verify before claiming, no Superagent chatter to the person) and in the state block: each branch says `on main` or `N unmerged`, `Piled: #N got M requests since its last finished report` (`piled`, `PILE_SPLIT` 5), (no "Active" line any more). (5) **`conductor_verify`** (`verifyAgent`): per agent the honest-Done verdict (below) and whether its newest commit is on the up-to-date main (`headOnBase`: `merge-base --is-ancestor`, or the squash-aware unmerged count), fresh from git; the prompt calls it before any "done / fixed / on main". (6) **Honest Done** (rules v5, `STATE_RULES_VERSION` 5; `honestDone` in shared/conductor-state.ts, the same check for the cards and `conductor_verify`): Done only with the agent's own DONE status line; words that sound finished give "Waiting · no DONE line"; a message sent after its last words or waiting in `queued_sends` keeps it Waiting ("a new message", `unreadOf`); a new message to a Done agent sets it Waiting at once; a turn that failed, hit a limit or said nothing is saved as Waiting ("stopped on an error", "usage limit", "stopped", "no report") instead of leaving an older Done; background work was already never Done. Tests: `shared/conductor-state.test.ts` ("honest Done": #182, #179, background, error/limit). **Strict Done (rules v6, 2026-12-01**, "a lot of things say Done but they're actually not done"; on the real stores 16 desktop / 36 iPhone Done → 8): a DONE line is Done only when its own report agrees (`doneContradiction`): not "DONE, except …", no question in plain words before it (`asks you: <question>`), no offer or announced next step ("Want me to…?", "Next I'll…", "let me know if…": `your next step`), no open item ("Not verified", "couldn't check", "what's left", "still on the board", "didn't get to": `left open: <the sentence>`; items it keeps out of the task, quoted labels and code do not count). An ask block beats a DONE line. A NEEDS YOU line without choices reads `asks you for …`. Re-judging (`recomputeStates` → `judgeLatest`) reads the chat tail (`afterLastReply`): a message after its last words or a later failed turn is never the old Done. A Done mark gives way to a queued message or a Conductor nudge. `conductor_mark_session` 'done' is refused unless `honestDone` passes or `person_confirmed: true` (the person said so); older Conductor done marks are re-judged. A review `inconclusive` is Waiting · for a clear review. The finish reporter still reports a contradicted DONE (kind result / needs-you) and the stall watcher never pushes a wait on the person (`waitsOnPerson`). **The phone groups by the Mac's `state`** (WireConductorSession.state/stateWhy; it used to call every idle agent with a summary Done); its Idle group reads Waiting and Later is its own. Tests: `shared/conductor-done-strict.test.ts` (every case, and `fixtures/agent-states-agree.json` that the desktop list, counts and iOS `AgentStatesAgreeTests` all check); real data `shared/done-audit-real.test.ts` (DONE_AUDIT_DATA, DONE_AUDIT_OUT: the table of every Done agent) and `e2e/conductor-done-strict-real.spec.ts` (COVE_PERF_DATA, DONE_SHOTS, DONE_TAG, COVE_APP_OUT). **Rules v7 (same day, the person: "done done … nothing left to do, not just it finished the user instruction")**: Done is done-done: also its commits on main (`ship-facts.ts` reads every repo it changed: its own checkouts, squash-aware unmerged from session-git, plus the commit ids its report names, looked up in the project's repos), else "Waiting · not on main yet". Done says where it shipped (`shared/ship-label.ts`): "in beta.87" (newest `v*` tag contains its commit), "in TestFlight 233" (newest "iOS build N for TestFlight" commit), "ships next beta / TestFlight", "live" (only docs/ of a repo with docs/CNAME), "on main"; `statusOfRow` reads the cache (`shipOf`, refreshed in the background, 5 min) so the list, counts and phone agree. **Ready to check** is a state (`ready`, violet eye, between Waiting and Done, own filter, sidebar "N to check", fleet strip, phone): READY TO CHECK: <what>, "WAITING ON you to try/install/check…", or a DONE report whose only open items are checks for the person (`doneVerdict`: unverified device/layout/real data, "on the board in Testing"); work left, a question, an offer or "needs your go" stays Waiting. `STATUS_LINE_RULE` tells workers the definition, to start a done-done report with "Done", and the four end lines. **Auto-close** (`shared/conductor-autoclose.ts`, `autoCloseSweep` with the 30 s finish sweep): a Done agent (agent's own judgement, not a hand mark, not a reviewer, git known, nothing unmerged) closes after the person saw it (the window's read mark `conductor:seen` from `seenNow` on the agent after it finished, or on Main after its finish report reached Main, or the person writing to Main), at the latest 24 h after it finished, never within 2 min; one quiet line in Main's chat ("Closed #207 … (done, in beta.87). A follow-up reopens it."); a send or the person's message reopens it (kv `conductor.autoClosed`). The phone's viewing does not count as seen yet (24 h covers it). e2e: the real-data spec with `COVE_E2E_AUTOCLOSE_GRACE=0` opens a Done agent, waits for the close and the line, and reopens it with a follow-up. Tests: `shared/conductor-autoclose.test.ts`, `main/ship-facts.test.ts` (real temp repos: tag, TestFlight commit, docs/CNAME, unmerged, multi-repo copy). **Main may not close a finished agent the person has not seen** (2026-12-01: Main closed #228 and seven others right after posting their finish reports, "why does it close by itself?"; its prompt had said to close finished sessions whose work is merged). `shared/conductor-close.ts` + `chats.conductorSeenAt` (`markSeen` / `seenAtOf`, `noteSeen` in conductor-tools, kept for Conductor chats only): **seen** = the person opened the agent's chat (the window's read mark → `conductor:seen`), kept its card expanded 3 s (`useSeenWhileExpanded`, not a hover), answered or wrote to it, wrote to Main naming its #N / key after it finished, or looked at Main within 10 min of its report landing there (`mainSeenCounts`; a look hours later is NOT seeing it: the real-data run closed #200 on that), or the phone said so (`conductor.seen`, companion `conductor: 9`; iOS sends it on opening a chat and after 3 s on an agent's inspector). `conductor_close_session` on a Done / Ready to check agent whose report is unseen is refused ("Not closed: the person hasn't seen #N's report yet. It closes by itself once they have (or after 24 h)…") unless the person's LATEST message in Main, within 10 min, asks to close or clean up (`personAsksToClose`: "close it", "clean up", "close and delete the finished ones"; "why is #228 closed?" and "don't close" do not). The person's own clicks (card, phone, bulk delete with its confirmation) are not gated. Auto-close (`autoCloseSweep`) reads the same `agentSeenAt`. Main's prompt says never to close a finished agent because it reported it. **Mid-work narration is never a finish** (#218 fired "Finished … needs the person" four times): a reply ending "…Now the UI tests…" / "Rebooting and retrying:" with no status line is Waiting · not finished (`endsMidWork` also reads "Now/Next/Then the…" and "-ing" starts; `judgeReply` and `finishKind` check it before any "your go" wording of an earlier sentence), and the finish sweep skips an agent that runs again or has a message waiting (`reportableNow`). Rules v8. Tests: `shared/conductor-close.test.ts`, `shared/conductor-mid-work.test.ts` (`fixtures/mid-work-218-2026-12-01.json`), `main/conductor-store.test.ts`, `e2e/conductor-close-gate.spec.ts` (the real tool over HTTP with a stand-in claude); real data `e2e/conductor-close-gate-real.spec.ts` (COVE_PERF_DATA, CLOSE_SHOTS). **A finished agent that mentions a usage limit is not stopped on one** (`isLimitReply` in accounts.ts: a line or two, no status line or markdown, limit words outside quotes; the stall watcher resumed #220 three times).
- **The Conductor clears finished agents itself** (2026-12-02, ten finished agents #254–#267 refused to close). **Seen** also = Main relayed the report in its chat (a reply naming the agent that says it finished) AND the person wrote anything after it (`relayedAndAnswered`, `relayTimes` in conductor-tools `agentSeenAt`; shared by the close gate and the sweep). **Ready to check that is really done** (`shared/conductor-ready.ts` `readySatisfied`, `promoteReadyDone`, run first in `autoCloseSweep` and `tidyProject`): a report that ends DONE but reads Ready because it names a non-person item ("Not done: no real-data check", "README pushed") becomes Done once its commits are on main and, if it said "next beta", a beta carries it; a check for the person, an unverified item or a READY TO CHECK line stays. `autoCloseSweep` also runs 20 s after start (every 30 s already). **Negation**: "Nothing was left to do" / "none left" is not an open item (`OUT_OF_SCOPE`; rules v11). Prompt: tidy on heartbeats without asking, "clean up" → `conductor_tidy`, one line. Tests: `shared/conductor-ready.test.ts` (#241's exact report); real-data replay `shared/conductor-autoclear-real.test.ts` (AUTOCLEAR_DATA = a clone's folder, AUTOCLEAR_PROJECT, AUTOCLEAR_OUT): 13 open → #217, #233, #265 (+ the agent itself).
- **Cleans up finished agents** (`shared/conductor-cleanup.ts` the rules, `main/conductor-cleanup-core.ts` the work with no Electron, `main/conductor-cleanup.ts` the wiring, `components/ConductorCleanup.tsx`). Two layers, both per Mac. FAST (`conductor.folderCleanup`: off / now / 30m default / 1d): a CLOSED agent's worktree folder and branch go once safe; the agent (chat, summary, ticket) stays, its `cwd` is cleared and `markPendingBranch` set, so its next message cuts a fresh folder from main (`setChatCutProbe` → `freshFolderCut` tells Main). An open Done agent keeps its warm folder (`folderTakes`, 2026-12-01: a follow-up in a fresh copy rebuilt everything cold); only the person's Clean up now (and the slow layer) takes it, and before its next message a kept copy that is clean, on a branch and fully in the up-to-date main is fast-forwarded to it (`main/warm-copy.ts`, `fastForwardDecision`, `git merge --ff-only`, called in companion/rpc.ts `sendToChatOnce`). A moved folder keeps its conversation: before a `--resume` the transcript is cloned to the new folder's `~/.claude/projects/<key>` (`transcript-carry.ts`). SLOW (`conductor.cleanupDays`: Off/7/14/30 default/60/90): records of agents closed (or Done and idle) longer than that are deleted after one history line goes to Main's memory; the first time it asks in the Conductor view (Clean up now / Keep everything / Change days). Safety (`judgeWorktree`, every doubt refuses): never the project's folder, a link, a path outside its own project's `.worktrees`, a folder a process works in (one `lsof -d cwd` per run) or whose agent runs, uncommitted/untracked work, ignored files that are not rebuildable (`unsavedIgnored`: a `.env` stays, `node_modules`/build output may go), commits not in main/origin/main/the recorded base (ancestor or `git cherry`), a folder another chat uses. Judged again right before each removal; removal only through chat-copy's `removeCopy`. A real `.superagent` in a copy is moved to `<project>/.superagent/from-agents/<copy>/` first (`rescueSuperagent`); if that fails nothing is removed. Agents that never had a copy (project folder) are never touched and not reported. Kept ones show "kept: unsaved work / unmerged work" on the card and once in a banner (Review / Discard / Keep). "Folders" line in Settings → Agents with a dry run (the panel only shows the count, in the Mac status popover). Jobs: never at launch. Slow: looked at every 30 min from 30 min after launch, runs at most once a day (kv `conductor.cleanupLastRun`) and only when the Mac has been idle 10 min and is not busy (`scanDecision`: load over 1.5 × cores or a heavy job running). Fast: every 30 min from 10 min after launch and poked on close / turn end, skipped while busy. **Sizes are never part of a decision and never walked by a scheduled run or the Folders line** (that `du` over every worktree of every project, node_modules and all, pushed the Mac's load to 135 on 2026-11-29): only the dry runs the person opens measure, one folder at a time, `nice -n 19 du` skipping node_modules / build output / .git (`sizeCommand`), 15 s timeout, cached a day, not while busy. Children (git, lsof, du) are tracked and killed on quit (`cleanup-children.ts`). **Test instances never run it** (`cleanupMode`): COVE_PERF_DATA or any test flag (COVE_USER_DATA, COVE_E2E_*, VITEST…) turns it off entirely, every entry point and the IPC (no size, no removal, no git, no database); its own e2e (`COVE_E2E_CLEANUP`, unpackaged, never with COVE_PERF_DATA) is a sandbox that only looks at folders under the temp directory (`allowPath`). Every removal and refusal is logged with pid and mode in `<userData>/conductor-cleanup.log`. Tests for the gates: `shared/conductor-cleanup-gate.test.ts`, `main/conductor-cleanup.test.ts`, `main/cleanup-children.test.ts` (also: no `du` anywhere but `sizeCommand` and Settings → Storage's userData). `conductor-tools` reaches it through `setCleanupProbes` (no import: unit tests mock the store). Phone: optional `removesInDays` / `keptReason` / `folderGone` on sessions; removed agents just disappear. **The countdown on Closed** (2026-12-03, "in closed maybe we show auto delete in x days"): every closed card says when it goes or why it stays, from the cleanup's own rule (`cardInfo`: the same skips as `candidates`, pinned included; `deletesAt` = the moment `isDue` turns true; `cleanupRule` reads `first`, so before the person's first OK a due agent reads "waits for your OK", never "deletes soon"). Words: `deletesLabel` (calendar days: today / tomorrow / in N days / soon) and `closedRuleLine` in shared/conductor-cleanup.ts; the line on top of Closed ("Closed agents are deleted after 30 days (asks first) · Change", "Kept until you delete them · Turn on" when Off) links to Settings → Conductor and scrolls to the setting (`lib/settings-focus.ts`). Off: no word on any closed card. **Never silent while it is on** (2026-12-04: the whole Closed list read blank in 2.1.3 because a slim closed row folds row 2 away, where the word lived; the DOM held it, the spec only read the DOM): a slim closed row keeps row 2 open for the word and the meta (`.cr.slim.closed` in agent-cards.css), the spec now checks the word is really on screen, and a pinned agent, one the person kept and one working in the project folder say "kept: pinned / you chose to keep it / works in your project folder" instead of nothing (`cardInfo`). Its element is `.cr-gone` (`.cr-del` is the card's trash button). `ConductorState.cleanupDays` / `cleanupAsks` carry the rule to the window and the phone (iOS `ConductorCleanupWords.swift`, same words; its harness takes `CONDUCTOR_CLEANUP_DAYS` / `_ASKS`). Real data: `e2e/conductor-closed-countdown-real.spec.ts` (COVE_PERF_DATA on a clone, COUNTDOWN_SHOTS, COUNTDOWN_TAG, COUNTDOWN_DUMP for the iOS harness, COVE_APP_OUT for an old build). Tests: `shared/conductor-cleanup.test.ts`, `main/conductor-cleanup-core.test.ts` (real temp repos, every refusal, fake-clock schedule), `e2e/conductor-cleanup.spec.ts`.
- **Nothing automatic closes an agent with unsaved work** (2026-12-06, "agent should never close something that has unsaved work!": the heartbeat tidy (`tidyProject` personAsked false, via `createWatcher` `deps.tidy`) closed reviewer #230 because its author was Done, with no look at its folder, which held `screener/.pin` written by the screener server its test run started; the card then read "kept: unsaved work"). `shared/close-guard.ts` the rules and words, `main/close-guard-core.ts` `settleForClose` (no Electron), `closeIfSafe` in conductor-tools the ONE gate: the finish sweep (`autoCloseSweep`, now async), the heartbeat tidy and `conductor_tidy` (`tidyProject`, async), and Main's `conductor_close_session` all close only through it; the person's own Close (card, phone) and `how: 'discard'` do not (a source-scan test counts the `closeSession` calls). It settles the agent's own copy (`<project>/.worktrees/<copy>` only; a project folder, link or outside folder closes untouched) the way the delete dialog does: tracked edits and new source files are committed on its branch (`git add -u` + named new files, `--no-verify`, never merged) and kept on a `rescue/<ticket>-<title>` branch with any commits not on main; settings / data files git ignores are compared with the project's checkout and copied to `<project>/.superagent/from-agents/<copy>-unsaved/` when they differ, then marked in `<gitdir>/superagent-saved.json` (fingerprint: count, bytes, newest mtime) so `unsavedFiles` (the folder cleanup, bulk delete) no longer counts them while unchanged; pictures, and anything a reviewer leaves, move into the copy's `.superagent/left-behind/` (moved to the project when the folder goes); logs, temp files and test output (`leftoverKind`) are removed. A conflict / merge in progress, an unreadable folder, a failed save or over 5000 files / 200 MB = `ask`: it stays open, and Main gets one `[Superagent] … was not closed: …` notice with a plain yes/no ask block to relay ("Leave it open" first, "Close it"; once per agent and reason, kv `closeGuard.asked:<chat>`); only after the person's "Close it" (a person message in Main within 10 min) may Main pass `unsaved_ok: true`. Not settled = not looked at again for 10 min (`RECHECK_AFTER_MS`). A settled close pokes the folder cleanup so the card's "kept" word is re-judged. Writing is allowed only where `closeGuardMayWrite` (conductor-cleanup.ts) says: the app, or in a test instance only inside the temp directory (cleanup sandbox or `COVE_E2E_CLOSE_SANDBOX`); otherwise an agent with anything to save stays open (`keep`). Decisions in agents.log (`close-guard`). Reviewers at the source: `REVIEWER_CLEAN_RULE` in `reviewerBrief` replaces "throwaway test files in your own worktree are fine" (scratch, screenshots and notes only under `.superagent/review/`; delete what running the app wrote before the VERDICT). SwiftPM's `.build` / `.build-*` are rebuildable now (supercut's 1.2 GB `.build` held 35 closed agents). Real data (clone 2026-12-06): 72 closed agents across 6 projects read "kept: unsaved work" (32 reviewers); after settling their real folders 70 are clean (49 files committed onto 10 rescue branches, 103 settings files copied, 98 pictures/notes kept, 1 temp link removed), 2 cannot be told (wepush #114: a folder of full clones; mff #198: a merge left half way). Tests: `main/close-guard-core.test.ts` (real temp repos), `main/close-paths.test.ts` (each path with unsaved work: settled or left open, never closed as is; the Main question; unsaved_ok); opt-in `main/close-guard-real.test.ts` (CLOSE_GUARD_DATA = a clone's folder, CLOSE_GUARD_OUT, CLOSE_GUARD_WRITE=1 writes into the real folders); real data `e2e/never-close-unsaved-real.spec.ts` (COVE_PERF_DATA = a clone, NEVERCLOSE_SHOTS: #230 and #198 reopened against sandbox copies; #230 saved then closed by the heartbeat, #198 stays open with the notice).
- **The delete dialog sorts the agents out itself** (2026-12-04, "when i try to delete and theres unsaved stuff can agent help with it? this is so annoying", then "i would not know what to do"; `shared/conductor-triage.ts` the words and rules, `main/conductor-triage-core.ts` the work with no Electron, `startTriage` in conductor-cleanup.ts, `Question` / `Confirm` in BulkDelete.tsx). The confirmation never shows a list to judge or a tick box. When it opens, `conductor:triage-start` settles every agent that needed a tick, one at a time, niced git, children tracked (`cleanup-children.ts`), progress "Checking 12 of 37…". Per agent: **clear** (nothing lost, silently on the one Delete button): commits already on main (ancestor, cherry, or a SQUASH merge: `git merge-tree --write-tree main HEAD` gives main's own tree, `contentOnMain`), ignored files (.env, data) identical to the project's own checkout, or a folder that is not the agent's (only the chat goes); **saved first**: commits that never reached main get a `rescue/<ticket>-<title>` branch in the project's repo (survives the agent's own branch), uncommitted edits a patch, differing / missing ignored files and new files copies, in `<project>/.superagent/from-agents/<copy>-unsaved/` (folder layout kept, file names only ever shown, never contents; over 5000 files / 200 MB it keeps the agent); **ask**: real work (commits, edits, new source files, never a link such as a symlinked node_modules) that was saved first, so the only question is "still want this agent?": plain words, "Delete (work is saved)" first, "Keep it", "Show me" (raw facts), one at a time and "The same for the other N"; **keep**: still working, shared folder, could not be saved or read, never deleted, one calm line. The end state reads "Cleared 25 agents. 14 need a quick yes/no.", then one "Delete N agents" button; "Details" lists every agent in words. Main decides: the answer's ids are cut to what the helper cleared or asked (`bulkAsks` in conductor-cleanup.ts); `applyBulk` still judges again and keeps the folder rules. It never deletes, never merges, never touches the project's checkout. A test instance (`off`) runs with `write: false` (nothing created, same verdicts); `COVE_E2E_TRIAGE_MS` slows it for screenshots. Tests: `main/conductor-triage-core.test.ts` (real temp repos: squash-merged, cherry-picked, truly unmerged, identical / different / missing .env, data folder, too big, edits, new file, running, symlink, never deletes), `shared/conductor-triage.test.ts`; real data `e2e/clear-unsaved-real.spec.ts` (COVE_PERF_DATA, CLEAR_SHOTS, CLEAR_PROJECT, CLEAR_PAUSE; real folders READ with COVE_E2E_BULK_READ). The card's own Delete uses the same dialog for unsaved files; its commits-not-on-main choice sheet (merge / keep branch / discard) is unchanged. The phone has no delete dialog.
- **Sweeps what agents left in `.worktrees`** (2026-11-30: 142 folders of links and a clean 2.7 GB worktree whose agent was long gone, on one Mac; `main/folder-sweep-core.ts` the rules and work, `main/leftover-folder.ts` the fs-only shell check, `runFolderSweep` in conductor-cleanup.ts the wiring). Every project, 10 min after launch then once a day (kv `conductor.folderSweepLastRun`), waits while busy, off in tests like the rest. Only folders NO chat's cwd points into, older than an hour (`MIN_AGE_MS`), no process working in them (one lsof; unreadable = no run): a folder of links only (no .git, no worktree) goes, links unlinked never followed, plain rmdir, its `.json` too (also while folder cleanup is Off); a copy whose every worktree is clean (`isDirty`) and whose HEAD is on the remote main (`onRemoteMain`: origin/HEAD, else origin/main / master; ancestor or `git cherry`) goes through `removeCopy` after `rescueSuperagent`; lone `wt-*.json` go. Uncommitted / untracked / own files or commits not on the remote main are kept and named in ONE quiet line in Main's chat, only when that list changes (kv `conductor.folderSweepKept`). `removeCopy` now also removes a folder of links left by `git worktree remove` and the copy's `.json`; deleting a chat on the Mac removes its copy right away when it holds only links (a copy with worktrees still stays as a branch row). Tests: `main/folder-sweep-core.test.ts` (real temp repos with an origin).
- **The person's Delete deletes** (2026-12-15, wepush #109 "I could not save its work safely, so it stays", Delete greyed: "if i want to delete something i should let me delete man"). Supersedes "keep" in the triage above for everything but an agent working right now. #109's copy held `fe-release`, a worktree the agent made of a nested repo (songpushapp/songpush-frontend) under a name the project lacks, so it was walked file by file, node_modules and all, past the 5000-file cap. Now (`conductor-triage-core.ts`): a loose folder that is a worktree is saved as a repo (`saveMember`: rescue branch in its own repo, patch for edits); rebuildable folders inside loose folders are skipped; a path over the cap is skipped and said (`Found.lost`, partial copy removed), the rest still saved; any part that fails is said, never a reason to keep; an unreadable or shared folder → only the chat goes. Words: `askWords(…, savedWhere(branches, folder))` names the branches and `.superagent/from-agents/…` folder, `lostWords` "Not saved: <where>: <why>. Delete still deletes the agent." The sheet's Delete is never greyed out (pressed while checking it deletes once saved; an unanswered question counts as yes, only "Keep it" holds), dark `.bd-btn.primary` uses `--accent-fg`. `applyBulk`: a ticked agent whose folder will not go or whose rescue failed loses its chat, the folder stays on disk. The main folder's own edits stay one calm line. Tests: `conductor-triage-core.test.ts` (#109 shape, too big), `conductor-bulk-delete-core.test.ts`; real data `e2e/delete-sheet-109-real.spec.ts` (COVE_PERF_DATA, DEL_SHOTS, DEL_PROJECT, DEL_TICKET, DEL_EXPECT=before + COVE_APP_OUT; switches to the project's Space).
- **Deletes several agents at once** (`shared/conductor-bulk-delete.ts` the rules, `planBulk` / `applyBulk` in `main/conductor-cleanup-core.ts`, `main/conductor-bulk-flow.ts` the life of a request, wired in `main/conductor-cleanup.ts`, `components/BulkDelete.tsx` + `bulk-delete.css`). Two doors, one flow: the Conductor's `conductor_delete_sessions` (filter `closed` / `closed_before` + date or "30 days" / `numbers`) and "Delete all closed…" under the Closed filter (`conductor:bulk-start`). Flow: plan → ONE confirmation in a window (`conductor:bulk-ask`, count, titles, per agent go / needs a tick / not deleted) → an 8 s Undo window (`UNDO_MS`; the rows are hidden at once through `lib/bulk-delete.ts`, NOTHING is deleted yet, Undo = `conductor:bulk-undo`) → delete, judged again per agent. What may go is decided in main from the plan and the ticked ids (a window cannot add an id). A running agent is never deleted, tick or not; unmerged commits, unsaved files, an unreadable folder, a project-folder / link / non-copy folder need that agent's own tick, and a tick still keeps the folder rules (a link or the project folder is never removed, only the chat goes; a folder a process works in is kept). Folder, branch and a rescued `.superagent` go through the same `removeCopy` path as the cleanup, and a history line goes to Main's memory. A test instance (`off`) treats every folder as "not ours": only folder-less agents go clean. **Only what the agent did holds it** (2026-12-01, 9 closed superagent agents read "unsaved changes"): an agent with no folder of its own (it read in the project's checkout, or its cwd IS the project folder) never removes, resets or cleans that folder (`sharesProjectFolder`, also enforced in `applyBulk`), and goes without a tick unless it changed files there itself: a snapshot of the checkout's dirty files taken at its first read-only run (kv `sharedSnap:<chat>`, `snapshotSharedFolder` in lazy-copy.ts, `takeSharedSnapshot` in `main/shared-folder.ts`), else for older agents the Edit/Write paths in Claude Code's session log or, by name, in its own `diff` events while it was around (`sharedEditsOf`); then `edited-shared`, "changed X in your project folder (they stay)". The checkout's own uncommitted edits are one calm line on the card with a View list (`plan.projectEdits`, `projectEditsLine`), never a reason to hold. In an own worktree, a `.superagent` at any depth is moved to the project (`rescueSuperagent` walks 3 deep), `out-before` / `out-after` / `.x-before-out` builds are rebuildable, and empty files / `test-results` at a copy's top are not loose work (`looseUnsaved`); a held row names its files. Real data: `e2e/conductor-bulk-dirt-real.spec.ts` (COVE_PERF_DATA, BULKDIRT_SHOTS, BULKDIRT_LABEL, COVE_APP_OUT; `COVE_E2E_BULK_READ` lets a test instance read, never remove). Tests: `shared/conductor-bulk-delete.test.ts`, `main/conductor-bulk-delete-core.test.ts` (real temp repos), `main/conductor-bulk-flow.test.ts` (fake timers); real data `e2e/conductor-bulk-delete-real.spec.ts` (COVE_PERF_DATA, BULK_SHOTS; clones the data with `cp -c`).
- **Deletes one agent from its card** (2026-12-02, "i should be able to delete from here"; `deleteOne` in `main/conductor-bulk-flow.ts`, IPC `conductor:delete-one` in conductor-cleanup.ts, `lib/delete-agent.ts`, `DeleteAgentButton.tsx` + `delete-agent.css`, `ChooseSheet` in BulkDelete.tsx). A trash on every card: the full list's hover toolbar and a compact card's own, left of its ⋯ (shown on hover / focus, row 1's end fades under it), plus **Delete Agent…** in the card's right-click menu (closed cards too; AgentGroupMenu). Same safe path as the bulk delete (`planBulk` with filter `{kind:'chats'}`): real work (a turn or background tasks; `prepare`) is refused and the trash is off with "Running now: stop it first" as its tooltip (aria-disabled, so the tooltip shows); an awake-but-idle process is put to sleep first. Nothing to lose → hidden at once with the Undo toast ("Deleting <name>…"), no dialog. Commits not on main → the close flow's choice in a sheet: **Merge to Main & Delete** (mergeCopy, judged again, then the same Undo; refused in a test instance), **Delete, Keep Branch** (forced, `applyBulk` `keepFolder`: only the chat goes), **Delete & Discard Work** (forced). Anything else held (unsaved files, an unreadable folder, edits in the project folder) → the usual confirmation card. Main still decides; a window cannot force more. Tests: `main/conductor-bulk-flow.test.ts` ("one card's Delete"), `main/conductor-bulk-delete-core.test.ts` (keep branch); real data `e2e/conductor-delete-one-real.spec.ts` (COVE_PERF_DATA, DELONE_SHOTS, DELONE_PROJECT=wepush; runs with COVE_E2E_BULK_READ: every open agent's surface, Undo, the window running out, the sheet, the compact column).
- **Idle agents sleep** (2026-12-01; research #228/#237: ~20 `claude` at ~250 MB, 5 GB, 0.2 GB free; `shared/agent-sleep.ts` the rule, `main/companion/reaper.ts` `sleepIdleAgents` the sleeper, `main/on-screen.ts` which chats a window shows, `components/SleepHint.tsx` + `sleep-hint.css`). An agent no window owns (Conductor agents, phone chats, routines, the dot) has its CLI process stopped after Settings → Agents → Memory "Put idle agents to sleep" (`cove.agentSleepMin`, default 10 min, 2/5/10/20/30/60 or Never); a window's own off-screen chat sleeps after min(2 min, that) (`windowSleepMs`, EasyChat). Never while: a turn runs (a tool call in flight is inside it), a permission/approval is open (`hasOpenApprovalFor` + `hasPendingGate`), background tasks / Monitors / sub-agents are live, it holds or waits for a heavy-job slot (`gate.stateOf`), its last word was a wait on the load (`agentWaitsOnLoad`), a window shows it (`agent:on-screen` from EasyChat's `visible`; a docked agent is ownerless, so ownership alone does not tell), it is being resumed after a restart, or **a shell of its own still runs** under its `claude` (`runsOwnShell`: a `zsh -c "source …/shell-snapshots/snapshot-…"`; one async `ps`, only when someone is due; on 2026-12-01 the old reaper stopped a supercut agent mid `run_in_background` test run the CLI never listed). Any probe that throws keeps it awake; it is judged again after the `ps`. Stopped with why `asleep: idle N min` (agents.log). Wake = the existing path: every send to a chat with no live agent (person, `conductor_send_to_session`, an answered ask, notices, nudges, restart/stall resumes, watches, loops) goes through `sendToChat` → `startAgent` with the chat's `claudeSessionId` (`--resume`), account and `cwd` as before. Not a state: `ConductorSession.sleeping` (no live process, resumable, not closed, not working; so after a restart idle agents read asleep too) draws a quiet moon beside the pill (full and compact cards). Tests: `shared/agent-sleep.test.ts` (rule, setting, hint, the `ps` shapes), `main/companion/sleep.test.ts` (sleep after idle, setting/Never, working, Monitor, approval, slot, load, on screen, own shell, a message during the look), `e2e/agent-sleep.spec.ts` (stand-in claude, `COVE_E2E_SLEEP_MS` / `COVE_E2E_SLEEP_TICK_MS`: sleeps, keeps Done, working / Monitor / backgrounded shell stay awake, a send resumes the same session id; SLEEP_SHOTS). Real data `e2e/agent-sleep-real.spec.ts` (COVE_PERF_DATA, SLEEP_SHOTS, SLEEP_PROJECTS, SLEEP_AGENTS, SLEEP_HOLD_MB; points the chosen agents at scratch folders in the copy): 24 real agents awake 5,775 MB → asleep 240 MB (the one still working).
- **Frees what agents leave** (2026-11-30, after load 430–610 twice from simulators, Electron test apps, dev servers and xcodebuilds left by finished agents; `shared/agent-leftovers.ts` the rules, `main/agent-reclaim-core.ts` the work with no Electron, `main/agent-reclaim.ts` the wiring). While an agent runs, a light `ps` (20 s) records what is under its backend process (pid + start time, so a reused pid is never taken; its own tool servers, `claude`, Superagent and its ancestors are never recorded; what was there when it was first seen is its plumbing). When it finishes (Done), has been idle 5 min with nothing it waits on (Monitor / background task, open approval, queued slot), is closed, or its turn is killed: ITS recorded processes (and what they started) get SIGTERM then SIGKILL and ITS simulators are shut down (`shutDownSimulatorsOf`); nothing else is ever touched (ownership tests in `agent-leftovers.test.ts`, triggers in `agent-reclaim-core.test.ts`). A shell command that boots a simulator by UDID claims the device for that agent (hooks.ts → `claimBootedBy`). Quiet UI: "Freed: 1 simulator, 3 processes" in the card's details (`AgentDetails.freed`), Simulators / Freed rows in the Mac popover (`MacLoad.sims/freed`), and a `Leaks:` line in Main's state block for anything a finished agent still holds (`leakLinesFor`). Off in test runs unless `COVE_E2E_RECLAIM=1`. **Simulators**: one booted at a time across all agents (`LOAD_POLICY.simBootCap`, `MAX_BOOTED` = 1; a second boot waits like a build, shown as `simboot` in the gate view, and after maxWaitMs it boots anyway), a fixed pool of one iPhone, one iPad Pro, one iPhone Duo that agents reuse (`shared/sim-pool.ts`; `chooseSimulator` assigns from the pool, creates the pool's one only when that kind is missing, answers `busy` instead of making a second), and extras beyond the pool deleted when unused (`sweepExtraSimulators`, every 10 min and after an agent is closed: `prunePlan` keeps one iPhone 17, one iPad Pro 11-inch (M5), one iPhone Duo (the exact name first, else the most recently used, renamed to the pool's name) and deletes the other devices the agents made — `madeByAgents`: Superagent's own record in `main/sim-created.ts`, a numbered copy, a name of no Apple device type — that are shut down, unused and not marked Keep; the person's own devices never, and nothing when Apple's names are unknown). **Claims are released** (`shared/sim-claims.ts`, `releaseStaleClaims` every minute and when a chat's simulators are shut down): a conversation's claim on a device goes when it is Done, closed or gone, or its agent has not worked for 30 min and the device is shut down and not shown; before this every device stayed "in use by" a finished conversation for good (21 shut-down simulators, 31 GB, 2026-11-30). One-off prune of a Mac: `REAL_PRUNE=1 REAL_PRUNE_OUT=<dir> npx vitest run src/main/sim-pool-real.test.ts`. **Conductor working rules** (`shared/conductor-capacity.ts`): reuse warm agents (about 1 iPhone, 1–2 desktop), no fixed cap on working agents (2026-12-02; see "Agents start freely" below): a spawn is held only for the Mac's load, low memory or the person's ceiling and starts by itself when that clears (`nextFromQueue` `room`), light checks (`LIGHT_CHECKS_BRIEF` is in every spawn brief); all in Main's prompt (`WORKING_RULES_PROMPT`). **Shared build caches** (`main/build-cache.ts`, seeded in the background whenever a copy or a repo of a set is cut, `seedInBackground` in chat-copy.ts): `.cache/tsc/*.tsbuildinfo` and loose `*.tsbuildinfo` at a repo's root or one level down, cloned (`cp -c`) from the newest sibling copy's, else the main checkout's (TypeScript records files reached through the linked node_modules by their real path relative to the tsbuildinfo, so only a sibling at the same depth matches fully): full `npm run typecheck` in a fresh desktop copy 16–80 s → 3–4.5 s wall, 25–34 → 5–6.5 CPU s. iOS DerivedData: `derivedDataName` (MD5 of the workspace/project path, two big-endian 64-bit halves as 14 base-26 letters each; verified on 17 real folders) + `warmDerivedData` (the copy's own, the main checkout's, else the newest sibling's, never one built in the last 90 s) → `seedDerivedData` clones `Build` under the copy's name and writes `info.plist`; containers include the main checkout's by relative path, since xcodegen projects are not in git. `seedDerivedDataPath(command, cwd)` does the same for an `xcodebuild -derivedDataPath <new dir>` (plus the Mac's module caches) and is meant for the PreToolUse hook; RESOURCE_PROMPT tells agents not to pass a fresh -derivedDataPath. Measured: a seeded DerivedData barely helps (superagent-ios cold 75 s / 228 CPU s vs seeded 63 s / 221 CPU s: Xcode keys build records by absolute source path, so a copy at a new path recompiles); the same copy's next build is 17 s / 19 CPU s, which is why an open Done agent keeps its folder. Already shared: node_modules/.vite and .cache (node_modules is a link), Playwright browsers (~/Library/Caches/ms-playwright), Xcode's ModuleCache.noindex / SDKExplicitPrecompiledModules for default-DerivedData builds. Numbers: `.superagent/perf-2026-12-01/worktrees.md`.
- **Looks at what runs, and stops what is idle** (2026-11-30; `shared/agent-processes.ts` the rules, `main/agent-reclaim.ts` `processesFor` / `stopListed` / `stopOthers` / `idleSweep`, tools in conductor-tools). `conductor_list_processes`: every process this project's agents started (the reclaimer's ledger) and every dev server or developer runtime (node, python incl. Xcode's Python.app, java, vite, npm…; `devRuntime`) that nobody of ours started but listens on a port or runs from a known folder (a Superagent project, an agent folder, /tmp; `folderLabel`), with folder, age, CPU, memory, ports and flags idle (no CPU time for 30 min, `IdleClock`), owner-done, orphan (parent died, agent not working), unclaimed. Automatic: a finished/closed agent's processes (tick) and, every minute, an agent's orphaned process idle 30 min while the agent is not working (`idleSweep`). Never automatic: anything not in the ledger (other projects, the person, older runs): the tool hands Main an ask block (`stopChoices`: a Stop per server, idle/oldest first, "Stop all idle") and `conductor_stop_processes` stops those only when the person's own last message in Main's chat (10 min, never a Conductor send or [Superagent] notice; `notePersonMessage`) names the pid or says "Stop all idle" (`personApproved`). Each stop is one quiet chat line (`carry-on` notice in Main's chat: "Stopped 3 idle dev servers from #181", `stoppedNote`). Main's prompt: call it after an agent finishes, when the Mac is busy and when the person asks what is running. Read-only real listing: `REAL_PROCS=1 REAL_PROCS_OUT=<file> npx vitest run src/main/agent-processes-real.test.ts`.
- **Clears the copies of the stores agents leave** (2026-12-01: 19 folders, 25 GB of `cove.db` / `transcripts.sqlite` copies in one project's `.superagent/`; `shared/store-copies.ts` the rules, `main/store-copy-cleanup.ts` the work with no Electron, `main/store-copy-schedule.ts` the timer and the agent lookup, wired in index.ts). A few minutes after launch, then every 4 h (30 min later when the Mac is busy; never in a test run): in every project's `.superagent/` (4 levels, never links, node_modules or .git), in each `.worktrees/*/.superagent` and `.worktrees/*/*/.superagent`, and in the copy helper's folder, ONLY files named like a store (+ `-wal`/`-shm`/`-journal`, + the helper's `copy.json`) with a SQLite header go: when no process has them open (one `lsof`; a failed lsof keeps everything) and the copy is older than a day, or its agent is closed or gone (`ownerLookup`: the chats named in `copy.json` `owners`, written by `data_copy` / `DataCopy?chat=<id>`; else the `.worktrees/<copy>` or `from-agents/<copy>` folder's chats) and it is 30 min old. A screenshot, video or report beside a copy stays, and so does the folder; an emptied folder goes. The live data folder is refused on real paths (a link into it too). Also Xcode DerivedData folders built from an agent copy (`…/.worktrees/<copy>/…`) that no longer exists, untouched for a day and not named by a running process. Kept in kv `storeCopies.last` / `storeCopies.total`; one quiet line in Settings → Advanced → Storage (`storage-copies`). Sizes are apparent (a clone shares blocks with its original). Not touched: caches inside a worktree that is kept (unmerged or unsaved work), the folder cleanup already removes whole closed copies. Tests: `main/store-copy-cleanup.test.ts`; read-only dry run on a real Mac `REAL_STORE_COPIES=<project> REAL_STORE_COPIES_OUT=<file> npx vitest run src/main/store-copy-real.test.ts`; real data `e2e/store-copies-real.spec.ts` (COVE_PERF_DATA with kv `storeCopies.last`, STORECOPIES_SHOTS).
- **Cleans its own temp files** (2026-11-30, Finder at 70–95% CPU with $TMPDIR open: ~56,000 entries, ~7,700 Superagent's; `shared/temp-cleanup.ts` the rules, `main/temp-cleanup.ts` the work, started in index.ts). Every 6 h from 15 min after launch, skipped while the Mac is busy, never in a test run: one run's scratch (names Superagent's code and its own tests make: `cove-*-XXXXXX`, `sa-*-XXXXXX`, `agy-sidecar-`, `shown-`, `pdiag-`, `sim-<ms>.png`…, see `SCRATCH`) after 3 h; files in `superagent-pasted` / `-uploads` / `-prompts` after 7 days; never what the Conductor's memory names (`referencedNames`), never a link, never another app's entry (Xcode's `TemporaryDirectory.*`, Brave, Playwright's own profiles). First run on the user's Mac: Superagent's 7,679 → 1,390 entries (6,289 removed), other apps' 50,263 untouched.
- **Schedules for the Mac's load** (`shared/conductor-load.ts` the rules, `shared/mac-procs.ts` reads one `ps`, `main/conductor-load.ts` the facts and the spawn queue; on top of the heavy-job gate, which it reads through `setGateView`). Main's state block gets at most two lines, only when relevant: `Mac load 89.0 on 18 cores (4.9×) — busy: hold new spawns; queued until it drops: #107.` and `Heavy now: running #103 tests 4m …; waiting for a build slot …; outside Superagent xcodebuild 550% CPU …` (outside = not in Superagent's process tree, found by the app's pid and by `SuperAgent.app` in the path; booted simulators are matched to their agent through `setSimOwnerProbe`; `ps` runs in the background every 20 s at most and only while load > 0.75 × cores). `conductor_spawn_session` on a busy Mac (`spawnDecision`: `isBusy`, load-policy's latch, "Hold back" on, no `now: true`) creates the agent but holds its brief (kv `conductor.held:<chatId>`, restored after a restart) and answers `Queued: Mac busy. …`; `nextFromQueue` starts the oldest once the load drops, one per minute, any after 20 min; a send to a held agent, Start now on its card (`conductor:start-held`) or closing it ends the hold. The prompt (`conductorPrompt`) tells Main to hold spawns, finish nearly-done agents first, never two e2e / app / iOS builds at once, and to brief targeted tests while iterating. A worker's messages carry `workerLoadNote` while the Mac is busy (through the turn prefix). The person sees one status in the agents header (`MacStatus.tsx`, own `mac-status.css`): a small dot beside "Agents N", words only when busy or someone waits (`statusLine`: `Mac busy · 1 agent waiting · 1/1 build slots`, neutral text, amber only on the dot; it sits in the header row with flex-basis 0 so it never moves the layout), and on hover or click a popover with Mac CPU / load, Superagent's CPU, build slots, who waits / builds by name, the Hold back switch, the agent-folder count and links to Settings (`cove:open-settings` with `detail.section`). In an opened agent it is a chip at the end of the header's "Agent N of M" line (`MacBusyLine chip`, `MacBusy.tsx`), and the header and the docked chat are ONE card (`agent-open.css`: header = top, `oa-chat-slot` = body, the progress bar is the seam, Running in background and the permission card are flush bands); a card or pill of an agent waiting for a slot or held says so (`slotPill`), not "Working". Tests: `shared/conductor-load.test.ts`, `shared/mac-procs.test.ts`, `main/conductor-load.test.ts`, `e2e/conductor-load.spec.ts` (a held spawn that starts when the load drops; a second heavy job that waits for the gate's slot through the real PreToolUse hook, its pill, the header, Main's lines, and the slot handed on; fake load through `COVE_E2E_LOAD` = a file "<load> <cores>", fake `ps` through `COVE_E2E_PS`; SHOTS=1 for light/dark pictures).
- **What runs, on the card** (2026-12-01; `shared/running-mini.ts` the rules, `components/RunningMini.tsx` + own `running-mini.css`). The opened chat's green "Running in background" strip, mini, under a card's summary: its sub-agents (ring spinner) and background tasks / Monitors (dot + age) by name, up to 3 chips, else 2 and "+N" (`miniFit`); a narrow card (container query, row under 330px) shows one chip and "+N"; the tooltip has the whole name. It replaced the grey "N agents working" chip. Compact / slim one-line rows show only a green dot and the count (`RunningCount`). The row folds in and out (no empty row, no jump). Data: main's reaper keeps each live task's name, start and tool id from the CLI's own `task_started` / `background_tasks_changed` / `task_notification` (`runningOfChat`), published as `ConductorSession.running` (pushed with the existing `busy` → `conductor:changed`, no polling), so it is there for agents no window shows; a mounted chat's `busy.what` is the fallback. The opened strip adds main's items it never saw start (`extraRuns` in EasyChat: an agent opened after its work began showed an empty strip). A chip click opens the agent and `cove:show-running` opens that sub-agent's / task's pill. Phone: `WireConductorSession.running`, `RunningMiniRow` on the card (a tap opens the agent). Tests: `shared/running-mini.test.ts`, `main/companion/reaper.test.ts`, iOS `RunningMiniTests`; real data `e2e/conductor-running-mini-real.spec.ts` (COVE_PERF_DATA, RUNMINI_SHOTS, RUNMINI_BEFORE + COVE_APP_OUT, RUNMINI_DUMP=<file> for iOS `RunningMiniUITests` via CONDUCTOR_STATES).
- **A card says what the AGENT does** (`shared/agent-card.ts` the rules, `ConductorCardDetails.tsx` + own `card-details.css`). Its line is, in order: the live step while it works, the latest sentence it wrote (`ConductorSession.latest`, from `assistant` events only via `tailOf`/`tailChatTexts`), its saved report line, never a message it RECEIVED (a Conductor send, the person, a `[Superagent]` notice): on 2026-11-29 #164's card read the Conductor's own "More from the user: …" (`lastChatPreview` counted `user` rows) and its details repeated the same 140 characters. A message newer than its last words shows only as a muted "New instruction" note (`newInstruction`). Expanding fetches `conductor:details` (`detailsOf`, on demand, never for the list): the last report whole in a scroll box, the last 5 steps with times, what it waits on and since when with Run now (`slotWords`, the slot's `since` from the gate; the card's own slot row hides while expanded), background work, the branch's commits not on main (`unmergedCommits`), and the latest instruction, folded and labelled. Nothing is shown twice (`sameText`). Tests: `shared/agent-card.test.ts` (the real #164 rows in `shared/fixtures/card-164-2026-11-29.json`); real data `e2e/conductor-card-details-real.spec.ts` (COVE_PERF_DATA, DETAILS_SHOTS; DETAILS_BEFORE + COVE_APP_OUT for an old build).
- **One question wherever it shows** (2026-11-30: answering an agent's ask on its card left Main's relayed copy open and clickable; `shared/ask-link.ts` the rules, `main/ask-ledger.ts` the records with no Electron, `main/asks.ts` the wiring and IPC, `lib/ask-views.ts` + `LinkedChoices` / `ChoicesSettled` in Choices.tsx, own `ask-settled.css`). An agent's ask in its chat, on its card and the copy Main relays are ONE question. A copy in Main's chat is linked to the agent's ask first by the hidden reference `"ask": "<N>/<hash of the agent's own question>"` (`askRef` / `withAskRef`: added to the agent's last ask block wherever Main is shown it, i.e. the finish report, the state block's ASKS THE PERSON and conductor_inspect_session; the prompt tells Main to keep `agent` and `ask` as shown), else by the lead `#N` (or `agent`) + alike options (`alikeOptions`: trimmed or lightly reworded labels, "Yes" is not "Yes, merge and deploy") + a similar question (`matchRelayed`; "#132" inside is a PR, not the agent), saved once found (kv `askLedger.links`). A row with no time (newer assistant ids `msg_…` carry no `at`; 2026-12-01 #224 stayed open for exactly this) is still linked: main takes its time from the chat log; `open: true` marks the card's "the agent's open question" request. **Only a pick answers a question** (2026-12-01, WePush #109: the person wrote "will we spam…" and "what are the 27 columns?" after an A/B ask, and the Conductor's copy read "Answered in #109's chat"): one rule, `askThread` in shared/ask-link.ts, read by the ledger (`asksInChat`) AND the card / Needs you (`askEntry` in conductor-tools): an ask closes only when the person's message IS one of its options (`optionPick`, "A, B" for several), a click or "Other…" is recorded through it (`answeredRecord`), the agent asks something new (`superseded`), or the agent says DONE / that the question no longer stands (`resolvesAsk`). Follow-ups, questions back and quoted replies leave it open on every copy (chat, card, Main's copy, phone); "Not now" only hides it. What a copy shows (`askView`): its own record, the agent's record (only if newer than the ask: an identical question asked again is new), else the agent's chat: picked → answered with the pick, closed otherwise → "No longer open", never "Answered" without a pick. Every click goes through `asks:answer`, which claims the question BEFORE any send (no double answer, also two clicks at once); a relayed copy's pick goes straight to the agent (`askFromDot`), never to Main; the card sends with `deliver`; a failed send reopens it. "Not now" is a record (`aside`), Show removes it. Records persist (kv `askLedger`, 2000 max). Main's state block lists answers of the last 2 h ("never call these open"). Phone: `conductor: 6`, `asks.views` / `asks.answer`; `conductor.send` to an agent with an open ask claims it too. Tests: `shared/ask-link.test.ts`, `main/ask-ledger.test.ts`, `e2e/conductor-ask-sync.spec.ts` (card → copy, stale copy refused, restart, copy → agent); real data `e2e/conductor-ask-sync-real.spec.ts` (COVE_PERF_DATA, ASKSYNC_SHOTS, ASKSYNC_PROJECT/TICKET/TEXT/CHOSEN; ASKSYNC_ONLY_COPY=1 + ASKSYNC_LABEL=before|after only pictures the copy, e.g. superagent / 224 / '6 full sections'; ASKSYNC_ANY=1 for relays named by ticket key, ASKSYNC_NTH=last, ASKSYNC_EXPECT=open + ASKSYNC_OPTIONS='A: 23 columns|B: 27 columns' for a question that must still be open, e.g. wepush / 109 with #109's chat cut back to the screenshot's moment).
- **Finish reports** (2026-11-30, WD-231: the Conductor said "#123 is still making the mockups, I'll show them here", saved no promise; #123 ended with DONE + 3 screenshots and nothing woke Main, so the person had to ask "status?"). The only wake-up for a finished agent was `remindOfPromises`, which needs a promise the model may not have saved. Now every worker turn end with a real result or a question for the person wakes that project's Main (`shared/conductor-finish.ts` the rules: `finishKind` = a DONE / NEEDS YOU / WAITING-ON-you status line, an ask block, or a finished report of substance; never failed/limit turns, acks, mid-work notes, "I'll check back", waits on builds; `main/conductor-finish.ts` the timers: one batch per project, 5 s debounce / 20 s max, held while Main's turn runs or the person types, one report per agent per finish (`finishSig`), dropped when Main already named the agent (`alreadyReported`, ticket keys included) or the person gave the agent new work). The `[Superagent] Finished: ...` message carries each agent's report and its screenshots as image lines; `JUDGEMENT_PROMPT` tells Main to answer it on its own, relay ask blocks word for word and call `conductor_verify` before saying done. A due promise reminder is folded into the same message; reviewer verdicts keep their own route. **Delivery is owned by the app** (2026-11-30, #195 and #194 finished and Main said nothing: the user was still on beta.84, which predates this feature, but the design also trusted one in-memory send): `chats.conductorReported` holds the finish (`finishSig`) whose report is in Main's chat, set ONLY when Main's own reply names the agent or the app posted the plain line itself (`plainFinishLine`, a `record()`ed assistant message, used when Main stays silent after one reminder, its turn failed, or the send failed 3 sweeps running). `finishedWorkers` (store) lists every open agent at Done / needs-you by its own judgement; `unreportedFinishes` (conductor-tools) adds its last reply and pictures and skips finishes older than kv `conductor.reportFrom` (first run: 6 h back, so old Done agents never flood Main). `FinishReporter.sweep` runs 10 s after start, every 30 s and 61 s after each finish: an unreported agent is sent after 60 s, verified after 90 s, re-asked once, then posted plainly. A held batch goes out anyway after 10 min. Notice kind `finished`. Tests: `main/conductor-finish-sweep.test.ts` (first attempt killed, send failing, silent Main, Main busy), `shared/conductor-finish.test.ts` (the real WD-231 reply, `fixtures/finish-wd231-2026-11-30.json`), `main/conductor-finish.test.ts` (batching, holding, 17 agents), opt-in `shared/conductor-finish-real.test.ts` (COVE_PERF_DATA, FINISH_REPORT).
- **Estimated progress** ("56% done"; `shared/agent-progress.ts` the rules, `main/agent-progress.ts` the in-memory tracker, `components/AgentProgress.tsx` + own `agent-progress.css`). Fed by watchConductor's events only (no polling; one throttled `conductor:changed` per project when the number moves). Trust order: the agent's task list (TodoWrite / TaskCreate+TaskUpdate, counted only after the tool result succeeded: real agents had TaskCreate disabled), its own `Progress: 3/5 steps` line (`PROGRESS_BRIEF` on spawn, `PROGRESS_ASK` added to nudges while it gives nothing), else phases (reading → editing → testing → pushing) plus time vs the project's median run (kv `conductor.runMs:<ws>`), shown as `~N%`, capped at 85. No evidence → no number. Done (the agent state, not "has a summary") = 100; needs-you keeps the number + "needs you"; smoothing never moves a guess back and lets a real list drop at most 8 per change. After a restart a track is rebuilt once from the saved events. Shown as a bar on the card's bottom edge + the meta line, under the opened agent's header, as a ring round fleet chips, in the sidebar Conductor row's hover, and as optional `ConductorSession.progress` / overview `progress` for the phone. Tests: `shared/agent-progress.test.ts`, `main/agent-progress.test.ts`; opt-in real data `e2e/conductor-progress-real.spec.ts` (COVE_PERF_DATA, PROGRESS_SHOTS).

## First run: the start surface and the Conductor's introduction (2026-12-01)

- **Start surface** (`components/StartScreen.tsx` + `start-screen.css`): shown whenever no project is on screen
  (a new person, or none open; App renders it beside the hidden workspaces, never instead of them, so their
  agents keep running). A big "Ask anything…" box (Return sends into a new chat in Chats via `cove:new-chat`,
  Shift+Return a new line), four example chips that fill the box, "Pick a folder to work on" (adds the project
  WITHOUT opening it, `addFolderProject` in `lib/start-surface.ts`, then lists it and "Open it"), and the
  Conductor card (landing line, three lines, a silent loop) with Start Conductor for the picked / chosen project
  (or Open the Conductor when it has one; Pick a folder to start with none).
- **Setting up** has a Conductor step after the choices (`OnboardingConductor.tsx`, "Step 3 of 4", shown once,
  `cove.conductorIntroduced`): Start a Conductor for <project> / Pick a folder to start / Later, and where to
  find it later. A start chosen there is kept in `cove.pendingConductor` and App opens the Start Conductor
  sheet once the app is on screen. Anything can open the sheet with `askStartConductor(ws)` (`cove:start-conductor`).
- **Existing users**: the sidebar's Conductor section with no Conductor (`ConductorEmpty` in Sidebar.tsx) shows
  one card (what it is + Start Conductor) until dismissed or a Conductor starts, then one "+ Start Conductor"
  line (`cove.conductorHint` {shownAt, dismissedAt}). Start uses the project on screen, else the only one, else
  a short list, else picks a folder first. ⌘K "Start Conductor" per project without one.
- The loop (`assets/onboarding/conductor-loop.webm`, 285 KB, still `conductor-still.jpg`) is cut from the landing
  film's real-app stills (agents list: ten agents starting, one asking); reduced motion gets the still.
  The iPhone's Welcome screen has a matching card (`conductorNote` in RootView.swift).
- e2e: `start-screen.spec.ts`, `onboarding-choices.spec.ts`; pictures `first-run-shots.spec.ts` (FIRST_SHOTS,
  FIRST_TAG, COVE_APP_OUT); real data `onboarding-conductor-real.spec.ts` (COVE_PERF_DATA, REALINTRO_SHOTS: with
  Conductors no hint; the same stores with Conductors cleared in the clone: hint, sheet, ⌘K, dismiss).

## Dictation (2026-12-01, Wispr Flow-style)

Hold ⌥Space or the composer's mic (tap = hands-free), speak, let go. Words show while speaking,
the raw text is in ~0.2 s after letting go, and a cleaned version replaces it ~1–2 s later with
an Undo back to the raw words.

- **Engine**: Apple's on-device SpeechTranscriber in `native/dictate.swift` (built by
  `native/build.sh`, shipped as `Resources/dictate`; needs the macOS 26 SDK to build and macOS 26
  to run). One long-lived helper process (`main/dictation.ts`), model kept loaded
  (`modelRetention: .processLifetime`). Framed stdin (`shared/dictation-frames.ts`: S start JSON,
  A Float32 16 kHz audio, E end, X cancel), JSON lines out (ready / partial / final with `ms` /
  error / unavailable). The page still records the mic (permission and the level meter stay as
  they were, and it works from the dot) and streams 64 ms pieces over `dictation:audio`.
  `DICTATE_ENGINE=dictation` tries DictationTranscriber instead (it honours `contextualStrings`,
  SpeechTranscriber ignores them, but it was less accurate and dropped phrases: kept off).
- **Fallback**: no helper or older macOS → Whisper base.en in the page worker (`asr.worker.ts`),
  as before. The page decides per dictation from `dictation:start`'s answer.
- **Cleanup** (`shared/dictation-cleanup.ts`, no Electron): Claude Haiku (`claude-haiku-5-5`,
  thinking off, 4 s timeout) gets the transcript, a vocabulary (`lib/dictation-words.ts`: projects,
  chats, `#N title` agents), the text before the caret and the last 4 messages; returns only the
  text. `cleanedText` refuses an answer that is not a rewrite. Tokens: the default Claude account
  first, then the others, skipping limited / signed-out ones and moving on after 401/403/429; a
  `token` account via `accountEnv`, login/config via the Keychain (never refreshed here). The
  AUDIO never leaves the Mac; the TEXT does when "Clean up what I say" is on (Settings → General
  → Dictation, `cove.dictation.cleanup`, default on). Speculative: a cleanup starts 250 ms after
  the words settle while still speaking, and is used at the end when `sameWords` matches.
  Typing during polishing takes the raw words at once (`skipPolish`).
- **⌥Space** is swallowed whole in the capture phase (press, key repeats, release, beforeinput;
  `lib/dictation-key.ts`): on a Mac it types a no-break space and the repeats of a held press used
  to push the text over. `e2e/dictation-hotkey.spec.ts` sends keys like macOS does (key down +
  the NBSP char, repeats) through webContents input events; Playwright's keyboard types no text
  while ⌥ is held and cannot show the bug.
- **Cues** (`lib/dictation-sounds.ts`): Web Audio tones (rising pair start, falling pair stop,
  one low note on a failure), about -26 dB; silent when macOS's interface sounds are off
  (`dictation:system-sounds`) or Settings' "Dictation sounds" (`cove.dictation.sounds`) is off.
  Every cue fires `cove:dictation-cue`; the mic shows a ring at the same moment (`cue-*` classes).
- **The phone** (superagent-ios, same day): the same cleanup through the Mac. `dictation.cleanup`
  {raw, words?, before?, context?} → {text, cleaned} (companion `conductor: 8`,
  `main/companion/dictation-rpc.ts` + its unit test; the Mac's "Clean up what I say" switch, kv
  `cove.dictation.cleanup`, applies; text only). The phone has no Claude token. Its engine is
  SpeechTranscriber too (`SpeechRun.swift`, checked on a Mac against the recordings by
  `scripts/dictation-bench/speechrun-check.swift`: a simulator has no speech model, so its UI tests
  script the words). Pieces: iOS `Dictation.swift`, `DictationCues.swift`, `DictationWords.swift`,
  PARITY.md's Voice dictation row. The companion e2e (`companion/e2e.test.ts`) was already flaky
  here (a different handful of tests fail each run with "ikm undefined"), so the RPC is covered by
  `dictation-rpc.test.ts`, not there.
- **Measure**: `src/shared/dictation-bench-real.test.ts` (DICTATION_BENCH=<samples>,
  DICTATION_BENCH_TOKEN_FILE, DICTATION_BENCH_OUT: helper at real-time pace + cleanup, WER vs said
  and meant), `scripts/dictation-bench/whisper.mjs` (the old engine's accuracy), and
  `e2e/dictation-flow-real.spec.ts` (DICTATION_FLOW, COVE_PERF_DATA, COVE_E2E_CLEANUP_TOKEN_FILE,
  DICTATION_FLOW_DATA, COVE_APP_OUT for an old build: stop → raw and stop → final in the app).
  Samples and results: `.superagent/dictation/`.

## Chat scrolling: opens at the newest message

`EasyChat` (every chat, the Conductor's Main and docked agents included) opens at its newest message
on the first painted frame (2026-11-30: a Conductor opened 140,000 px above its end). Rules:

- Only a scroll somebody asked for unpins the bottom: wheel, touch, scroll keys, a pointer held
  down in the transcript (scrollbar, selecting text), or a jump the app makes on purpose
  (`markIntent`: Show in chat, a request scrolled into view, the ↓ button). Any other scroll while
  pinned (the whole transcript replacing the tail drawn first, rows measuring, virtualizer
  corrections) is put back at the end in `onScroll`.
- While a chat opens (mount, shown again, tail → full transcript; 1.5 s) a layout effect pins it
  before every paint and dispatches a scroll event so the virtualizer's window follows in the same
  frame; `initialOffset` makes its first window the end. A chat the person scrolled up in keeps its
  place while it stays mounted (`keptTopRef`).
- A spec that scrolls with `scrollTop = …` must send a wheel event first, like a person.
- Real-data check: `e2e/conductor-open-bottom-real.spec.ts` (COVE_PERF_DATA, BOTTOM_SHOTS): every
  frame after each open, switch and return sampled for its distance from the end.

## Our own right-click menus

The sidebar's right-click menus (project, chat, branch, file) are drawn by the app, not macOS
(`src/main/ctx-menu.ts`, `components/ContextMenu.tsx`). Main still builds the same
`MenuItemConstructorOptions` template with its `click` handlers and calls `popupMenu(win, template)`;
the window gets a plain description (`ctxmenu:show`), draws it at the right-click point (taken from
the window's own `contextmenu` event, not the screen pointer), and the pick comes back as an id
(`ctxmenu:pick`) that runs the item's own `click`. Arrows, Return and Esc work; a click away closes it;
it holds native views (browser pane) back with the overlay lock. The browser pane's page menus
(`browser.ts`) stay native: a native view sits above all HTML, so a drawn menu could not show there.
e2e: `context-menu.spec.ts`.

## Keyboard shortcuts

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

## Agents start freely; the Mac decides (2026-12-02, "why limit to 4 agents?")

The fixed cap of 4 working agents (`ACTIVE_MAX`) is gone: the Conductor's receipt "Queued: 4 agents are already
working" held a ticket on a Mac at load 4 of 18 cores. `shared/load-policy.ts` `agentRoom` is the one rule
(`AGENT_LIMITS`), `main/conductor-load.ts` `roomNow(active, now?)` feeds it the facts.

- An agent starts at once while the Mac has room. It is held only when (in this order): the person's **ceiling** is
  reached (Settings → Advanced → "Most agents working at once", `GovernorSettings.maxAgents`, 2–30 or No limit,
  default 12, per project, kept in the same `governor` kv as "Hold back"; applies even with Hold back off), the Mac
  is **busy** (the heavy-job gate's latch: load ≥ 2.5 × cores until < 1.5 ×; Hold back on), or **low on memory**
  (free RAM minus ~250 MB for the agent < 1 GB kept free; `freeMemMb` = Electron's `getSystemMemoryInfo().free`,
  `COVE_E2E_FREEMEM` in tests; Hold back on). `now: true` / "Start now" skips all of it.
- The reason is honest and carries the numbers: `Mac busy: load 23 on 18 cores`, `Mac low on memory: 1.1 GB free,
  an agent needs about 250 MB`, `12 agents are working, the most at once is 12 (Settings → Advanced)`. It is in
  the receipt Main gets (`capacityReceipt`, `queuedReceipt`), stored with the held brief (kv `conductor.held:<chat>`
  `why`/`short`), on the card's pill (`Queued: Mac busy | low memory | agent limit`, `ConductorSession.queuedWhy` /
  `queuedShort`) and under "Waiting to start" in the existing Mac popover (`ConductorLoad.why`; no new indicator).
  Held agents start by themselves when it clears (`createSpawnQueue` `room` = `roomNow(...).ok`, then the load check).
- Prompts say "no fixed number of agents": `WORKING_RULES_PROMPT`, `JUDGEMENT_PROMPT (b)`; the state block's "Active:"
  line is removed. Tests: `shared/load-policy.test.ts` (calm, busy, ceiling, memory, now), `main/conductor-load.test.ts`
  (`roomNow` with a fake load, a held agent starting when the load drops and when one finishes),
  `shared/heavy-jobs.test.ts` (the ceiling surviving a store round trip).

## Favorites in the sidebar (2026-12-02, a power user: "my project & chat view gets longer & longer")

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
- Settings → General → Favorites: "Add the chats you work in" (`cove.favoritesAuto`) and "Remove added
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

## Performance notes

- Never run git (or any child process) synchronously on the main thread in a path a window polls:
  `session-git.ts` reads a Conductor session's branch / unmerged / files in the background (cache,
  4 at a time) and `sessionsOf` answers from the cache; tools that need fresh facts use
  `sessionsOfFresh` / `freshGit`. With 22 sessions the old sync version froze the app 1–5.5 s.
- **"Unmerged" is against the up-to-date main** (`session-git.ts`, tests `session-git-base.test.ts`): origin/<default>
  when it is ahead of the local main, else the local one; rebase merges (`git cherry`) and squash merges (touched files
  equal in the base, or the same zero-context patch-id among the last 200 base commits) read 0; files are against the
  merge-base. A background `git fetch origin` per repo at most every 5 min (4 at a time, off under vitest, quiet
  offline); a remote ref older than 15 min gives `unmergedApprox` ("~N", no landing proposal). The Conductor's list shows
  "main is N behind" with a Pull the person asks for (`conductor:pull-main`, fast-forward only, never automatic).
- Project icons (`project:icon`) are kept between launches (kv `iconDetected:<path>`, a week) and
  found one at a time.
- Opt-in perf specs: `PERF=1 npx playwright test e2e/perf` (22-session Conductor, idle cost), and
  `COVE_PERF_DATA=<folder with copies of cove.db and transcripts.sqlite>` for a real-sized store.
- **The CPU budget** (`e2e/perf/budget-perf.spec.ts`, report in `.superagent/keep/perf-report.md`): idle,
  window hidden, nobody driving, all app processes < 2 % over 60 s (`PERF=1 COVE_PERF_DATA=…`; measured
  18.6 % → 1.0 % on the real store, 25 agents). The Playwright-driven test reports each state
  (Conductor focused / unfocused / hidden, git per minute, running animations); with Playwright attached
  Chromium never reports a page hidden, so it does not assert. `PERF_APP_MAIN` measures another build.
- Rules that keep it there: no frame loop that runs when nothing moves (`useAnimatedNumber` and
  `useArrivingText` each asked for a frame every frame forever: the GPU helper never slept); pollers go
  through `visiblePoll` (lib/sight.ts) and anything main can push is an event; while another app is in
  front only endless loops pause (entrances still play), hidden pauses all (`app-asleep`); main tells
  the page the window's real state on load. Git reads (session-git.ts): counts kept by commit (an
  unchanged agent costs 2 git processes), `touchGit` on an agent's tool results and turn end, max ages
  60 s working / 5 min idle / 30 min closed, `GIT_OPTIONAL_LOCKS=0`, fetch every 10 min and never on
  battery. Project icons: `force` at most every 10 min per project (it was a third of main's time with
  15 agents). The installed app's own hot-main profiles are in `<userData>/diagnostics/main-*.cpuprofile`.
- **Main under live load** (`e2e/perf/stream-perf.spec.ts`, `PERF=1 COVE_PERF_DATA=…`; budgets: 15 agents
  streaming → main < 15 % of a core and event-loop lag p95 < 50 ms; nothing streaming, window visible → main
  < 3 %). A stand-in `claude` replays real `~/.claude/projects/*.jsonl` sessions as stream-json (deltas at
  ~70 tokens/s, real tool gaps), starting just before each session's first screenshot; one agent is opened
  and sent from its docked chat so the window owns it and draws every delta. It reports main/renderer/GPU
  CPU, lag p50–max, GC, what main sends the window and invoke calls per channel, and keeps a main CPU
  profile (`STREAM_OUT`). 2026-11-29 (beta.81, main 50–98 %): 62–66 % of main's busy time was
  `files:thumbnail` decoding Retina PNGs, because Markdown's `img`/`code` renderers were inline functions
  (a new component type per render) and every streamed token re-mounted every picture in the reply.
  Rules now: Markdown's element renderers are module-level and read options from `MdContext`, never
  inline; `files:thumbnail` answers from `ThumbCache` (path + mtime + size + width, 48 MB LRU) and decodes
  the kept ≤1600 px copy instead of the original when it is current; `worktree:list` runs once per
  project at a time (`coalesce.ts`: callers during a run share one follow-up run). The browser process's
  % in `memory.log` counts every thread (V8 GC workers too); the JS profile shows the main thread only.
- **The click budget** (`e2e/perf/click-perf.spec.ts`, report in `.superagent/keep/click-perf/`): every
  everyday click (sidebar → Conductor, Conductor → an agent, agent → agent, back, Conductor ↔ a chat, the
  Browser / Files / To-do panes, the Closed filter) paints its new view in < 100 ms median and < 250 ms
  worst (`PERF=1 COVE_PERF_DATA=…`; 20 rounds; React commits and the components that started each
  re-render come from a devtools hook; `PERF_CLICK_PROFILE=<dir>` saves renderer and main CPU profiles,
  `PERF_CLICK_PROFILE_RUN=all` one per run). What it took (2026-11-30, opening an agent 458 → ~95 ms):
  `movedSinceSeen` parsed the whole seen-map from localStorage on every call (it runs in store selectors
  and every sidebar row); an opening chat drew nothing until its whole transcript (6-60 MB) came over
  IPC, so it draws the last 40 items first (`chat:load-tail`, read-only on main; `items` and saving
  wait for the whole one); the Conductor list and a desk's Main id are remembered per project and drawn
  at once; `ChatDesk` and `EasyChat` are memoized; the docked agent follows its slot's slide by style,
  not a store update per frame; `messageCount` counts on from the last seq instead of a COUNT over every
  agent's history; `files:list` is async and shared per folder; hot SQL in store.ts is prepared
  once (`stmt`). Keep new per-click work off main and out of render.
- **Resource governor** (`governor.ts`, `heavy-gate.ts`, `shared/heavy-jobs.ts`): an agent's heavy shell
  command (type check, build, test suite, e2e, install, xcodebuild; parsed by `shared/shell-parts.ts`,
  quoted text never counts, named test files and type checks do not wait) takes one of a few slots in the
  PreToolUse hook. **Every number is in `shared/load-policy.ts`** (`LOAD_POLICY`). No limit unless the Mac is
  busy: load ≥ 2.5 × cores until it falls below 1.5 × (a latch in `loadSample`); then "Heavy jobs at once while
  busy" (auto ≈ cores / 9, 2 on 18 cores), 1 at ≥ 4 × (load 89 on 18 cores was the meltdown). Always one Xcode
  build and one e2e run that opens windows (`opensWindow`: --headed/--ui/--debug, COVE_E2E_QUIET=0, cypress
  open) at a time (`kindCaps`; a capped job does not block the queue behind it; "Xcode" includes SwiftPM since 2026-12-02: `swift build|test|run`, `swift package plugin…`, the same through `xcrun [-sdk X]`, and the process scan's `swift-test` / `swiftpm-testing-helper`, ~78 % CPU each in a supercut agent's test run), except while the Mac is idle
  (load < 1 × cores, the gate's `idle` dep: nothing waits, one past a limit per 5 s). A wait is shown on the card
  only after 10 s (`shownWaiting`), and after 2 min the job runs anyway (`late`), 10 min while the Mac is busy
  (`maxWaitBusyMs`); a job held by a one-at-a-time cap (Xcode, e2e) waits the 10 min whenever the Mac is not idle (beta.88 on the user's Mac: five iOS agents each ran "anyway" after 2 min). **Limits that hold** (2026-12-01, popover "6 of 2 in use" at load 55, 11 agents working with a
  cap of 4): two e2e runs at once whatever the load (`kindCaps.e2e`, except idle); between idle and busy gated
  starts are paced one per `warmGapMs` (8 s) so a burst cannot outrun the 1-minute load; heavy work an agent runs
  WITHOUT a slot (a script's xcodebuild, a `node render.mjs` with headless Chrome + ffmpeg) is found in a light `ps`
  of each agent's tree (`shared/untracked-heavy.ts`, ≥ 150 % CPU per kind, every 15 s, only when not idle) and
  counts against the slots and caps; type checks are not counted as "in use" in the popover; slot waits over 10 s
  and late runs are in agents.log (`heavy-gate`). Every agent process runs at nice 5 (`agent-priority.ts`,
  `LOAD_POLICY.agentNice`; children inherit), so the window and the person's apps go first only when cores are
  short. The agent gate (`roomNow`, below) holds for sends too: `conductor_send_to_session` to an idle agent while
  there is no room holds the message like a spawn (`now: true` overrides), keep-going nudges and stall resumes wait for
  `roomFor`, and a spawn held only for room waits up to 45 min (`QUEUE_ROOM_MAX_WAIT_MS`). Released on the command's `tool_result`, turn end, exit, a
  dead hook request, or a 20 min lease;  "Run now" on the card skips; a
  permission prompt gives the slot back while the person decides. Settings → Advanced: "Hold back agents
  when the Mac is busy" and "Heavy jobs at once" (kv `governor`, applied live). The Conductor delays
  keep-going nudges while loaded (10 min at most); its CPU / load / slots numbers are in the agents
  header's Mac status popover (`MacStatus.tsx`); held spawns, Main's load lines and the busy rules are `conductor-load.ts`, which reads the gate
  through `setGateView` (wired in `startGovernor`) and the same `loadSample` (calm in a test run). Claude
  only (Codex and Antigravity get the prompt rule, `RESOURCE_PROMPT`).
- Read-only agents start without a worktree (`shared/copy-plan.ts` `spawnCopyPlan`, `main/lazy-copy.ts`, `lazyCopyBeforeWrite` in copy-on-write.ts): a Conductor spawn with icon research or test whose brief asks for no change, in a project that is one repo, is marked `lazyCopy:<chat>` = wait; its messages run in the project folder (pending-branch flag kept, so the sidebar still shows it as a new chat; Codex gets its copy at once: no hook). Its first write (Edit/Write, or a shell command `writesFiles` says writes, in the checkout) cuts its worktree through `cutChatBranch`, is held back, and the agent is told to work in the copy (absolute paths, `cd` first); after that (`cut`) writes into the shared checkout are redirected until it restarts in the copy. A folder of repos already starts as links (cutRepo on first write).
- Agent folders (`agent-folders.ts`): an install in a copy turns the linked node_modules into a
  copy-on-write clone first (never writes through the link), `npm ci` becomes advice to use install;
  holders get a Time Machine exclusion. Simulators (`sim-idle.ts`): only a conversation's own, 3 min after
  its turn, never one nobody owns or another conversation shares mid-turn, nothing while Simulator.app is open.
- Compacting the stores (`storage-compact.ts`): Settings → Advanced asks, the app restarts, and
  `runPendingCompact` VACUUMs with the system `/usr/bin/sqlite3` before anything opens the stores.

## Checks

`npm run typecheck`, `npm test` (vitest), `npm run lint`, and
`npx playwright test` for e2e — from `app/`.

The e2e suite runs quietly (no windows, headless Brave) and should be all
green. **Never launch an app build from /tmp or from a folder without its
node_modules** (an old build for a before/after run is built inside `app/`,
e.g. `electron-vite build --outDir out-before`): it cannot find better-sqlite3.
`src/main/boot.ts` is main's first code (out/main/index.js; the app is
out/main/app.js): in an agent run (`SUPERAGENT_AGENT_RUN=1`, set in every
agent's shell) or a test run (COVE_USER_DATA / COVE_PERF_DATA / COVE_E2E_*) it
sends `dialog.showErrorBox`, uncaught exceptions and a failed load to stderr
with exit 1 instead of a native dialog (`boot.test.ts` launches a build missing
better-sqlite3). Never import anything heavy into boot.ts. `COVE_E2E_PROJECT` seeds a project with no conversation, unlike adding
one in the app, so a spec that needs the composer creates a chat first (see
smoke.spec.ts). Opt-in live specs spend tokens: `CLAUDE_LIVE=1` for
loop-live, `CODEX_LIVE=1` for codex-live.

The companion e2e suite needs the relay repo beside this one. Without it the
suite skips itself, which is why CI stays green.

- **Nothing closes an agent that still holds work of its own** (2026-12-09, "why would unsaved work be closed?", a repeat of 2026-12-06). Facts on a data_copy: #194 #195 #199 were auto-closed on 2.1.4-beta.2, which was built BEFORE the Dec 6 gate (`869ba33f` shipped in beta.3, not yet installed: check the installed version first); #167 was closed by Main's own `conductor_close_session how:'keep'` (the gate only asked for a `how`). "kept: unsaved work" on a Closed card only ever meant the clean-up kept the FOLDER; it now reads "folder kept: …". Now (`closeIfSafe` runs `settleForClose(…, {strict: true})`): edits not saved anywhere, a new non-junk file, a settings file that differs from the project's, or commits not on main (recorded base) in ANY repo of its folder = verdict `keep` (`kept: 'unsaved' | 'unmerged'`), nothing written, the agent stays open with the card's Not finished mark "Not finished: unsaved work (<repo, count>)" (`markNotFinished`; `releaseNotFinished` in the 30 s sweep once a later look is clean). What the copy only inherited from the project's own checkout (same content) is not the agent's (`ownWork`). Main's close tool refuses `how: keep|discard` on such an agent unless the person's LATEST message asks to close (`personsGo`, with `unsaved_ok`) and hands Main an ask block ("Close anyway"); the card's Close click asks natively first (`heldWork` + `setConfirmCloseProbe`, a No keeps it open as Not finished); the phone's Close is refused with "close it on the Mac". Tests: `main/close-paths.test.ts` (every path, dirty + unmerged), `close-guard-core.test.ts` (strict). Real data: `e2e/conductor-closed-countdown-real.spec.ts` (shots in `.superagent/closed-unsaved/`).
- **Closed has no "kept" state** (2026-12-09, "the one in closed should all be automatically deleted! no 'kept' state is allowed"). `judgeWorktree(f, closed)`: a closed agent is always due at its countdown, pinned or "Keep" included (`candidates`); work its folder still holds (edits, ignored data files, commits not on main) goes to a rescue branch / `.superagent/from-agents/…-unsaved` first (`Deps.rescue` = `settleForClose` non-strict, write) and then folder and agent go; a folder that is not its own copy (project folder, link, outside `.worktrees`, shared with a staying chat) only loses the record; a process in the folder, a failed save or an unreadable folder just waits for the next run, never shown. `cardInfo` returns only `removesInDays` / `deletesAt` for a closed agent (never `keptReason`), `cleanupView.keptNotice` is empty, the bulk delete dialog has no tick for closed agents (open ones keep it). Anything that holds work is never closed in the first place (the 2026-12-09 close guard above). The iPhone had no kept wording. Tests: `main/conductor-cleanup-core.test.ts`, `conductor-bulk-delete-core.test.ts`, `conductor-cleanup.test.ts`, `e2e/conductor-cleanup.spec.ts`, real data `e2e/conductor-closed-countdown-real.spec.ts` (no meta matches /kept/).


## Switching Conductors stays fast (2026-12-09, "switch between conductors is super slow")

- **Warm the others, freeze the hidden** (`lib/prewarm.ts`, `lib/use-live-store.ts`). Every project you open stays mounted so its agents keep running, so every mounted view must cost nothing while hidden. `ConductorPanel` takes `live` (= the desk is on screen): hidden, it reads no live store updates (`useLiveStore` keeps the last value), skips pushed `conductor:changed` reads and wire snapping, and catches up in the frame it is shown. Before this, with agents streaming, hidden trees did 3x the work of the one on screen (188k component renders in 10 s against 99k on the real stores) and a click waited behind them. `useMountedChats` subscribes to WHICH chats are busy (`busyKey`), not to every step. The panel reads only its own project's busy / to-do entries (`pickOf`). New hidden-view subscriptions to the whole store are the thing to avoid.
- **Idle pre-warm**: 4 s after start, one project every 1.5 s (max 8), and on hovering a Conductor row, each project's Main chat is mounted hidden (`warmChat` in the store, `cove:warm-workspace`), so a first click is a warm switch (first visit 364 → ~140 ms median, worst 1204 → ~300). `openConductor` shows the Main it already knows and confirms with main afterwards (no round trip before the click paints). `localStorage cove.noPrewarm=1` turns the warm-up off.
- The virtualizer's synchronous flush is skipped for 400 ms after a view is shown (its first re-measure is not a scroll). The remote picture cache is bounded in bytes (24 MB), not only in count.
- Perf: `PERF=1 PERF_CLICK_SWITCH=1 PERF_CLICK_ONLY=switch COVE_PERF_DATA=<clone> npx playwright test e2e/perf/click-perf.spec.ts` (+ `PERF_CLICK_CHURN=1` for streaming updates and the hidden-render budget, `PERF_HEAP_SNAPSHOT=<file>`, `PERF_SWITCH_SHOTS=<dir>`). Real app in each theme: `e2e/conductor-switch-theme-real.spec.ts` (COVE_PERF_DATA, SWITCH_THEME_SHOTS; the sidebar is see-through to the Mac's vibrancy, so page pictures put a stand-in backdrop behind it). Run perf specs one at a time; they close their Electron instance.

- **Idle emulators and worktree dev servers are stopped by Superagent itself, no ask** (2026-12-09, "i thought we do these automatically?"; the Mac swapped with three 5-6 GB Android emulators and idle `python http.server`s left by other projects' agents). `shared/idle-sweep.ts` (pure, `idle-sweep.test.ts`) + `autoStopIdle` in `main/agent-reclaim.ts` (every 60 s). Stops: an Android emulator (qemu-system-*, `emulator` launcher) under 5% CPU for 30 min (10 min when macOS memory pressure is not normal or < 2 GB available, then only the biggest one per sweep), and a dev server / watcher whose folder is under `.worktrees/` under 2% CPU for 30 min. Only when no ledger agent owns it, it is outside Superagent's own process tree, and no live session works in that folder. Never: CPU in use, an emulator under Android Studio, servers outside `.worktrees/`, simulators/Xcode. One line in memory.log: "Stopped N idle … freed X GB". The quiet clock starts when Superagent first sees a process, so a restart restarts the 30 minutes.


## Memory: browser pages sleep, old projects are let go (2026-12-16)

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

## The Conductor knows what is not released yet (2026-12-09)

"Conductor should have overview on stuff like this: one is not released yet, do you want to release etc." `shared/release-overview.ts` (words, `unreleasedBlock`) and `main/release-overview.ts` (git, cached 5 min, refreshed in the background): per repository of the project, the commits on main after its last release: the newest version tag on main (desktop style) or the newest "build N for TestFlight / App Store" commit (iOS); bookkeeping (version bumps, `[skip ci]`, merges) left out; a repo with neither marker is not reported. `buildStateBlock` puts it in Main's state block as NOT RELEASED YET, whole when new or changed, else one "unchanged" line; the prompt rule "Not released yet" tells Main to raise it once per set as an ask block (Release a beta / Not yet) and never release without the person's yes. Tests: `shared/release-overview.test.ts`, `main/release-overview.test.ts` (real temp repos). Not built yet: a card in the Conductor view and the phone.

## Chrome for Testing

Any Playwright/Puppeteer Chromium launch (scripts, e2e) passes `--use-mock-keychain` and `--password-store=basic`, or macOS asks for "Chromium Safe Storage" in the login keychain. Agents are told this in `app/src/main/prompts.ts`.

## Naming: it is "Superagent Control" (2026-12-17)

Skydive became "the Dot" ("lets not call it skydive anymore"), then "dot is used by openai already" and the person picked **Superagent Control**. Computer use, the live screen stream and the menu-bar icon are one feature with that name, in UI text (Settings group "Superagent Control", switch "Let Superagent Control use this Mac", What's new "Superagent Control: in your menu bar"), prompts, tool descriptions, docs and future notes. Past release notes (`app/notes-2.1.22-beta.1.md`, `notes-2.1.23-beta.1.md`) keep the old name; internal identifiers (`dot.ts`, `dot.*` keys, `#dot` hashes) and verbatim quotes stay. It stays beta-only: stable builds must not show it.

## The dot's voice session (2026-12-14, Dot plan T6)

"Talk" beside the dot's mic: a session that keeps the on-device dictation engine listening one segment at a time
(`renderer/src/dot/Dot.tsx`, rules in `shared/voice-session.ts`, no Electron). A 900 ms pause sends the sentence through
`dot:ask` (a second one while the agent works goes `into` the same chat as a follow-up, queued like any follow-up: it does
not interrupt the running turn); a whole-utterance "stop" / "wait" / "cancel" / "hold on" (never a sentence that only
contains the word) is checked on every partial and takes the Stop path (`computer:stop` + `dot:stop`). The microphone is
closed (`dictation.cancel`) when the session ends: the button, the talk shortcut, 2 idle minutes, a refused microphone
(the error line with Open System Settings stays; typing still works) or the dot closing. Audio stays on the Mac. Nothing
here grants permissions; every action still goes through computer-use's gate, review pause and Stop paths.
Tests `shared/voice-session.test.ts`; e2e `e2e/dot-voice.spec.ts` (stand-in engine and agent, fake microphone, SHOTS=<dir>).

- **Computer use pauses (2026-12-15)**: the wait after an action is `pauseAfter(kind, quiet)` in computer-timing.ts (type/fill 250, plain key and scroll 300, everything that can open a window 450; quiet steps of `computer_do` less, and the batch waits the rest once before it looks); `open_app` waits for the app to be in front (`waitForFront`), not 900 ms. Numbers and the local-model / Haiku evaluation: `.superagent/computer-speed/REPORT.md`; opt-in bench `computer-bench.test.ts` (COMPUTER_BENCH=1).
