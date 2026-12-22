# Remote control (the phone as this Mac's screen, trackpad and keyboard)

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
- **Removing the phone ends its session at once** (2026-12-22): `companion:revoke` closes the phone's
  connection, whose `remoteConnGone` ends the session in the same call: queued input is refused, a picture being
  taken is thrown away, the banner goes. Proven on the real app and relay with a phone that goes on sending
  (`e2e/phone-remote-control.spec.ts`, needs `COVE_E2E_RELAY=1`, or the quiet run never dials the relay).
