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
- Same page + origin/proxy + scheme + realm share one question. A rejection
  says "not accepted" on the next prompt. Cancel calls Electron's callback without credentials.
  Navigating away, tab removal, page destruction/crash and sleep release pending callbacks.
- Only the visible full pane displays its question; background tabs wait. The opened
  agent's **miniature preview does not show the form**: open its full browser pane to answer.
  Page-opened windows show their own prompt and hold their opener's chat's tools.
  The view follows the pane bounds and detaches with the existing HTML overlay lock,
  so it cannot cover an app dialog or spill across another split pane. Keyboard ownership
  uses `watchPlace`; opening a challenge does not raise an unfocused app window.
- **What an agent can and cannot see** (F1 of the security review; `main/http-auth-guard.ts`). A check of the page's
  text once it has loaded proves nothing about later, so there is none. From the moment a password is sent, until the
  page is left, the whole chat's browser is closed to agents:
  - **Cannot**: read the page, screenshot it, run a script, click, type, scroll, wait for text, list console, network
    or tabs, go back/forward, reload, `sign_in`. No text is judged "clean" and let through. Computer use is refused in
    **every** chat (the page could be on the screen). Console and network events are not recorded meanwhile. The
    "page now open" line sent with a message leaves the page out, `pane-debug.log` writes `(closed page)`, and the
    page's title is replaced by its site name everywhere we publish it. The phone's picture of the page and the mini
    browser's picture stop too, because they use the same capture path.
  - **Can**: `browser_navigate` to another address, `browser_close_tab`, `browser_ask_user`. Not while the window is
    still waiting for the person: then only `browser_ask_user`.
  - **What opens it again**: only an address Superagent itself loads (address bar, `browser_navigate`; `leavingFor`)
    that is not closed. A link, script or redirect of the closed page leads to a closed page, whatever the site.
  - **What stays closed**: the signed-in site for that chat while the app runs, and each address reached from the
    closed page (kept as a digest). An address the chat had open before the sign-in is not closed by it (S4).
  - **Cost, on purpose**: an agent cannot work on a site behind this kind of sign-in, nor behind a proxy that asks for
    one (every page comes through it). The person's saved-login offers are off in that chat meanwhile.
- **A closed page's address** (second and third review) may hold the password in any part, the host too, and it is still
  known when the password is long forgotten. So it is not scrubbed but replaced: `publicAddress` gives only **the site the
  person signed in to** (`closedBy`; nothing for a proxy) for tabs, saved tabs, the phone, `browser:create`, the mini
  browser and the computer-use refusal. It is never put in the address history. `publicText` drops every other address
  from log lines. Only the window's address bar gets the real site (`bar`), which nothing saves. A page is closed from the
  start of a load to a closed address. `openInTab` closes the address for every caller; main keeps the real one for one
  load (`opensOn`). After a restart such a tab opens the signed-in site's front page. Copy Link, Copy Page URL and Open in
  Browser still use the real address.
- **A closed page is never opened again; leaving it takes a new page** (2026-12-31, T1 to T6). Three rounds each found one
  more thing a closed page carries along (its history, `navigation.activation`, a failed address, `window.name`), so nothing
  is cleaned any more. `by` in `browser-http-auth.ts` only goes from open to closed, whatever reports it (request, redirect,
  failed load, another page of the pane); only a load that never became a page is undone. When Superagent itself is asked
  for an address agents may see (address bar, new-tab page, `browser_navigate`), `pageFor` (`browser.ts`) puts a new page,
  and a new phone-sized copy, in the pane's place and throws the old one away. The address is loaded once. The cost: Back
  is empty after leaving, and leaving for a download shows the new-tab page. Any other load (a link, Back, a page's own
  script, Search Google) stays closed. **A new way to load an address in a pane goes through `pageFor`.**
- **What takes a page's place must not find the old one still listed as closed** (V1). A new phone-sized copy took over
  "closed" from the copy before it, whose end the browser reports later, and so nobody was ever let in again. Now
  `destroyTwin` drops the copy's entry itself (`dropPage`), and a copy is closed only when the page it copies is.
- **An agent's `browser_navigate` throws the person's signed-in page away**, with its Back and anything typed in a form and
  not sent (V3). Known and left so: in a new tab beside it the agent would still be refused everything, because one
  signed-in page shuts the whole chat out, and letting it in there would loosen that rule. The refusal tells the agent
  what it would throw away, and to ask first. That is an instruction, not a lock.
- A tab a closed page opened, and a closed page that slept, start closed (`makePane`'s `closed`). Closing a tab only hid
  its page: one that shuts agents out is now destroyed (`browser:tab-closed`), or they stayed out with nothing to see. The pane's
  own ✕ does the same for all of the chat's tabs (`browser:pane-closed`, V2); opened again, the pane asks the site anew.
  Hiding the browser with its button in the strip, or going to another chat, keeps the page and the pause: the
  computer-use refusal names the page and says a hidden one counts.
- **Closed tabs wait** (Y1): a tab that shut agents out is saved with `asks` (`browserTabs:<base>`). When the pane or the app
  opens again it keeps its site's name in the strip but loads nothing, so asks nothing and pauses nobody, until the person
  goes to it (`waiting` in BrowserTabs.tsx). The first tab may be missing from the saved ones: it was closed.
  While a site asks and has no page yet, the pane's address is still empty: the window alone gets `bar` (the address
  typed) and `asksAt` (the site, which names and saves the tab); our own new-tab page (`OUR_PAGE`) is never an address.
  A closed page's tab has its site's name, never its own title.
  **While a sign-in is asked for, the bar and the tab name the site that asks** (J1), also with another page still on
  screen: `bar` and `tabName` go to the window alone. All three take it from the question itself (`askedBy`, K1), never
  from where the page is, goes or what its title says: a page can start a slow load that redirects to a bank and ask
  meanwhile. A load that is redirected to or arrives at another site drops the open questions (K2, `clearFor`); a page's
  `did-navigate` can come after the next load has asked, so that load's `own` question stays. A pop-up's bar (`popup-window.ts`: `asks`, `focusQuestion`) follows the
  same rule: it names the site that asks, the question lies below it, however small the window. The kept zoom list
  (`zoomSiteOf`) has only the signed-in site of a closed page, and nothing of one behind a proxy's sign-in.
  **Typing goes to the question, never to the page below** (F1): from the moment it lies over the page it has the
  keyboard, if the page had it (`passKeyboard`, keyboard-owner.md). The page has it back only after the person's own
  answer; a question that goes any other way leaves it with nobody (F1b). What is saved and told to agents stays the site signed in to. `browser:state` carries `asks`; `changed()` fires when asking begins or ends too.
- The pane's ✕ is on whichever tab is on screen (`onClosePane`, Y2), not only on the first, which may be closed.
- A built-in pane with no page answers no script: `driver()` waits a second for one, then says `NO_PAGE` (Y3), not a time-out.
- Addresses are compared by `addressKey` (`shared/bare-address.ts`) everywhere: without a name and password, `|` as `%7C`.
- **A load that ends without a page** (S3: a download, an empty answer, stopped) puts things back as they were, unless the
  page itself used the sign-in meanwhile, its pop-ups and phone-sized copy too (`undo`). An error page is a page and stays closed.
- **A name and password typed in the address** (`typed-login.ts`) answer first and open no window; refused, the window
  comes up. Such a page is **not** closed to agents, as before the window existed.
- **What the person is told** (R3): a line in the prompt, a bar on the closed page (`ClosedBar`: the site itself, or a page that came from it), and the computer-use refusal
  names each held page's site, chat and project (`heldPages`). In a page too low for the form the prompt grows up and
  down over the space around (`promptBox`); the site's name and buttons never scroll away.
- **Leaving one signed-in page ends all of them**, because Chromium can only forget every sign-in at once. Keeping them until
  the last page goes would keep credentials for longer; instead the next question says why it asks again.
- **Other chats and projects.** Chromium keeps HTTP sign-ins for the whole session, which all projects share, and signs
  other panes in without a question. While one is alive, a pane of any chat that asks that site for anything (page,
  frame, image) is closed before the request leaves (`seen`). A request nobody can attribute (a service worker) closes
  every chat's browser until the sign-in ends.
- **How long a password is kept** (F2). In main's memory only, by page and challenge, for that chat's scrub alone.
  A refused one is forgotten when the site asks again; all of a page's go when it is left, closed, asleep or crashed for
  good. Then `clearAuthCache` runs (again after a second, for a request that was under way) and the site's HTTP cache is
  dropped. Another tab with such a sign-in is then asked again, not told its password was wrong.
- **How much a page may ask** (F3; `PROMPT_LIMITS`, `PromptBudget`). Per pane, its pop-ups included: 4 questions waiting,
  32 requests on one question, 3 wrong passwords, 6 questions a site and 10 a pane in 5 minutes. After Cancel that site is
  quiet for 60 s. The page's own reloads, and an agent's navigation, do not reset it; the address bar and Reload do.
  Every request turned away or dropped gets its answer (the site's 401).
- **Who listens to requests** goes through `main/page-requests.ts`: Electron keeps one `onBeforeRequest` listener per session, and
  "Get my invoices" needs one too (own-page.ts). A second direct call would silently end this guard.
- **Panes made in the background** (F4) ask once the person opens them: `makePane` wires every pane.
- **Not covered.** What a page stores for its own site (cookies, localStorage, service workers) stays
  readable to a later page of that site, in another chat (the notice says so). The server knows the password: a hostile one can show it later on another site, or to another chat
  after the sign-in ended. A script an agent left in a page of the same site before the sign-in could store what the
  server echoes. Files are not browser tools: an agent's shell can read Chromium's profile (cookies, site storage) and,
  if macOS allows it, take its own picture of the screen. A downloaded file's name and contents are
  the site's own.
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
- Verification: `shared/http-auth.test.ts`, `main/http-auth-guard.test.ts`, `main/browser-http-auth.test.ts` (the wiring
  with a stand-in Electron), `e2e/browser-http-auth.spec.ts` (tests F1 to F4 by name) and
  `e2e/browser-http-auth-window.spec.ts` (R1 to R3 in the real window; R1 and R2 fail on `d036bb86`), and
  `e2e/browser-closed-table.spec.ts`: 7 ways to reach a closed page x 4 ways to leave x all an agent can read (all fail on
  `d914b4dc`; add a row for a new way). Every spec blocks outside addresses (`OFFLINE`). (A stand-in agent, fresh data, quiet
  windows, mock Keychain, invented logins on loopback only). Pictures: AUTH_SHOTS=<dir>,
  kept in `.superagent/browser-auth-popup/`.
  Unproven: Digest and NTLM handshakes, HTTPS sites, a real proxy, service-worker requests, the effect of
  `clearAuthCache` on other tabs' HTTP/2 downloads, real-browser runtime.
