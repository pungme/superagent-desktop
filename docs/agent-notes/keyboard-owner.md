# The keyboard stays where the person put it (2026-12-22)

"sometimes superagent is hijacking textfield from me while typing!!!" One rule, in `main/pane-key-guard.ts`
(pure) and `main/keyboard-owner.ts` (wired): the keyboard belongs to the place the PERSON last clicked or typed in
(the app's page, the floating chat, or one browser pane). Nothing else moves it.

- The thief was the previous guard (73ddd84f): it asked "a key in the app in the last 2 s?". Clicking a page field right
  after typing got the keyboard pulled back to the message box; a longer pause left the box unprotected; an agent's click
  counted as the person's. There is no clock now.
- Clicks come from `before-mouse-event`. `input-event` never fires for a click in a frame from another site.
- macOS gives a page the keyboard just BEFORE it hears of the click, so a hand-back waits 40 ms; keys meanwhile are replayed.
- An agent's or the phone's input is wrapped in `playingInput(paneId)`. New synthetic input must be too.
- **Never call `webContents.focus()` in main for a page or the app's window**: on a Mac it also raises the window over
  the app in front. Use `giveKeyboard` (a shortcut or command) or `restoreKeyboard` (only in a focused window).
- A new view that can hold the keyboard needs `watchPlace` (offscreen panes were missed before).
- One exception to "nothing else moves it": a sign-in question over a page (`passKeyboard`, browser-http-auth.ts). Only the
  page below gives it up, never the chat; a window not in front gets no focus, only the owner changes; and passing it on is
  no click or key of the person in that page (`pass` clears the gesture). A pop-up's page is a place too (`popupPlace`).
- **Nobody can have the keyboard** (`NOBODY`, `nobodyBut`; F1b). The page below can take a question down in the middle of a
  password for another site (another load, `window.stop()`, closing itself). The page has the keyboard back only after the
  person's Cancel or Sign in (then only if the page that is HERE is of the site that asked: `mainFrame.url`, never
  `getURL()`, which can name a load on its way). In every other case keys are dropped, in the app's own page too: a Return
  must not land in the chat. It ends with a click anywhere, a shortcut (not ⌘V and the other editing ones), a command
  (`giveKeyboard`), or a question of the SAME asker. A question of another site gets nothing before a click. Another
  window of ours that comes to the front inherits it (a pop-up that closes itself), until the person answers the question
  (`questionAnswered`). After Sign in it is still nobody's but the same asker's (R1). A shortcut pressed in the question that
  takes it off screen (⌘T) is the person moving on: the app has the keyboard (`leftByShortcut`).
- To put the keyboard in a page for the person use `focusPage` (the question over it first); something that is not the
  person's own act right now asks `keyboardKept` first.
- Agent tools that click, type, load or switch tabs wait up to 15 s while the person types in that same chat's browser,
  then fail with `PERSON_TYPING`. `browser_ask_user` no longer raises Brave / Chrome; its card has the Open button.
- Brave / Chrome / Edge (`external-browser.ts`): started with `--no-startup-window`, every agent tab made by `openBehind`
  (`background: true`). Only `showBrowserWindow` raises it, on the person's click. A Google or Cloudflare refusal in an
  agent's tab no longer opens the sign-in window by itself: `handOver` shows the "agent needs you" card, its Open button does.
- Computer use from behind: `giveBack` keeps watching 1.5 s for an app that comes forward late, unless the pointer moved.
- Dictate anywhere types only into the field it started in (`focusctx insert --field`).
- `returnFocusToUser` (browser.ts) never fires on macOS 27: `lsappinfo` prints `bundleID="…"`, its pattern wants
  `"CFBundleIdentifier"="…"`. Do not just fix the pattern: it cannot tell a person's click on our window from a theft, and
  would throw them out of Superagent while an agent browses.
- Page side: after an `await`, use `refocus(el)` (lib/composer-autofocus.ts), never a bare `focus()`.

Tests: `pane-key-guard.test.ts`, `browser-http-auth-keyboard.test.ts` (the question, with the real owner), `external-browser.test.ts` (opens behind, asks first), `phone-browser-input.spec.ts`, `e2e/pane-key-guard.spec.ts`, `e2e/keyboard-owner-real.spec.ts` (COVE_PERF_DATA, KEYS_SHOTS).
`COVE_E2E_OUT=<folder>` runs them against another build.
