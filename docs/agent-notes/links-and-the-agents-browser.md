# Links and the agents' browser: Superagent's browser by default (2026-12-01)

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

## A check inside a sign-in form (2026-12-30, "cannot get this website to work with superagent brave browser")

A browser under remote control says so (`navigator.webdriver`), and Cloudflare's check then fails, also for the person's own
click. Google and the whole-page "Just a moment" were handed over already; a box INSIDE a site's form (Turnstile; 360dialog)
was not: the site only says "The security check couldn't be shown". Brave Shields does not block it. Nothing is hidden or
faked: the person signs in in a Brave without the agent.

- **Found by itself**: the box is an `iframe` target whose `parentFrameId` is the page (`watchEmbeddedCheck`). After 8 s the page
  is read once (`LOOK_AT_CHECK`: a password field? an answer? never what is typed). Not passed, on a sign-in page only
  (`checkNeedsPerson`): the card in the chat, "Open Brave", Done. A tab the person opened is asked about too, never closed under them.
- **By hand**: "Sign in yourself" in the pane's bar and behind the settings button (`openForPerson`): the page held up by a check,
  else this chat's page, else the front tab. It used to open Google's sign-in whatever the page.
- **Agents**: `browser_ask_user` with `without_agent: true`.
- No cookie is known to mean "signed in" on any site, so `cookieNames: []` watches none: Done, "I'm signed in", the person's own message
  (not a notice or a Conductor send: those closed the window under them, `noteUserMessage` says which), closing
  the window or ten minutes end it. The page and its session cookies survive both reopenings (tried on Brave).
- Tests: `google-signin.test.ts`, `sign-ins-check.test.ts` (`src/test/check-site.ts` is a page that fails the same way;
  `COVE_E2E_CHECK_HOST`, quiet runs only), real data `e2e/sign-in-check-real.spec.ts` (COVE_PERF_DATA, CHECK_SHOTS, CHECK_PROJECT).

## Browser username/password challenges (2026-12-30)

"we dont support popup for username password for the browser window?"

- Reproduced on `7c8f52b2` with a loopback HTTP server: the built-in pane loaded the server's
  401 response without a sign-in prompt. Electron's internal `login` listener is present,
  but the app supplied no answer UI.
- `main/browser-http-auth.ts` watches each pane's Electron `login` event and page-opened
  popup. `preload/http-auth.ts` draws a separate sandboxed WebContentsView over that page;
  it has no bridge to the app renderer or the website, no scripts from the website, no
  navigation, no DevTools. Main accepts answers only from that view's main frame, with
  its current nonce; preload accepts trusted submit/click/Escape events only. Return submits.
  The password goes to Electron's callback, never into website JavaScript or the app renderer.
- The prompt names the requesting origin (including a non-default port), warns on HTTP,
  and labels a proxy by its own host and port. Proxy transport security cannot be inferred
  from the destination's HTTPS URL, so its warning explicitly says that. Realm text is
  never displayed. Cross-origin subresource/frame requests are cancelled, rather than
  attributing them to the top page (`shared/http-auth.ts`). Top-level redirects update attribution.
- Same pane + origin/proxy + scheme + realm share one question. Three submitted attempts
  per challenge per navigation, then cancel to the server's own response. A rejection
  says "not accepted" on the next prompt. Cancel calls Electron's callback without credentials.
  Navigating away, tab removal, page destruction/crash and sleep release pending callbacks.
- Only the visible full pane displays its question; background tabs wait. The opened
  agent's **miniature preview does not show the form**: open its full browser pane to answer.
  Page-opened windows show their own prompt and hold their opener's chat's tools.
  The view follows the pane bounds and detaches with the existing HTML overlay lock,
  so it cannot cover an app dialog or spill across another split pane. Keyboard ownership
  uses `watchPlace`; opening a challenge does not raise an unfocused app window.
- `main/http-auth-guard.ts`: browser tools and `sign_in` are refused for the whole chat,
  and computer tools globally, while a question or response inspection is pending.
  An already running agent navigation returns a sign-in waiting message immediately
  (`authAware`), instead of waiting for the person inside `loadURL`. MCP checks before
  and after each relevant tool; driver calls also check. The form waits while a computer
  tool is already running. A pane with DevTools open cancels authentication instead of filling.
- Submitted secrets stay in main-process memory for this app run only (including the
  username:password pair used by Basic), for output redaction. No new credential store.
  Known forms are removed from MCP text, pane logs, and published page titles/addresses.
  Console/network events during the hold are discarded. The response is checked in every
  frame before tools resume; a reflected secret keeps the page held until a clean navigation
  or close. This uses the existing DOM echo representation (`login-echo.ts`), with no
  ordinary-word exemption for HTTP passwords. It is not proof against an arbitrary hostile
  server: delayed/novel encodings, images/canvas and page scripts that defeat DOM inspection
  need independent security review. Do not describe the passing fixture as such a proof.
- Saved-login fill/save is deliberately **not connected**. The existing grant, fresh-page,
  top-form and form-target rules do not describe an HTTP challenge or proxy. The existing
  "Save this login?" form path and its approval rules are unchanged.
- The person's Brave/Chrome/Edge was checked **only in code and docs**. `external-browser.ts`
  enables Page/Runtime/Network and sends Page.navigate; it does not enable Fetch authentication
  interception or supply auth responses. Therefore no suppression of the browser's own HTTP
  auth prompt was found. CDP's [Fetch definition](https://github.com/ChromeDevTools/devtools-protocol/blob/master/pdl/domains/Fetch.pdl)
  makes auth interception explicit with `handleAuthRequests`; Electron documents its own
  [login event](https://www.electronjs.org/docs/latest/api/web-contents#event-login).
  No real browser, profile or Keychain was opened for this work.
- Verification: `shared/http-auth.test.ts`, `main/http-auth-guard.test.ts`, the existing
  `main/computer-tools.test.ts`, node/web typecheck, and `e2e/browser-http-auth.spec.ts`.
  The latter uses a stand-in agent, fresh data, quiet windows, mock Keychain flags and
  invented credentials on loopback only. Covers right/wrong/three attempts, Return/Escape,
  cancel, concurrent requests, cross-origin frame, proxy, response echo, MCP refusal/output,
  logs, navigation/close/sleep, background and overlay lock, split bounds, popup windows and
  agent navigation waiting. Pictures: project `.superagent/browser-auth-popup/`, light/dark,
  650 and 280 CSS-pixel panes. Playwright forces light by default, so picture tests also
  set its media preference. Digest and NTLM handshakes, real-browser runtime behavior and
  arbitrary hostile response transformations remain unproven. No merge or release; independent
  security review is required before landing.
