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
