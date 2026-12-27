# Computer use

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
