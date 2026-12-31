# Saved logins (2026-12-07, "secure credentials store that superagent can use to sign in, like Muse")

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
  the card. A routine cannot ask. Every use leaves an audit line in the chat. In work an Apple Watch message started
  (`isWatchTurn`) a kept "Always" does not count and none can be given: it asks each time and says why.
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
- **Save offer**: the pane preload sees a trusted submit with a password in the top page or in a frame
  the frame rule below allows (`logins:capture`), never while an agent acts or the pane is sealed; offered
  in that chat for 10 min, under the origin of the frame that held the form. A user name given on an
  earlier step is remembered for 5 min.
- **Offer for the person** (2026-12-25, "why is it not asking to do password autofill?"; `main/login-hand.ts`,
  `shared/login-offer.ts`, `preload/login-offer.ts` the small view, `preload/login-fields.ts` finding the
  form): someone signing in by hand gets a key at the field, the accounts under it, "Add login…" when
  nothing is saved. They pick, it fills, they press Sign in. It is a view of its own above the page: the
  page cannot read, call up or press it, and it knows user names, never a password. It lists every login
  saved for the site; project scope still governs agents only.
  - **Frame rule** (`offerSite`): matched against the exact origin of the frame that holds the form, as the
    browser reports it. Every page around it must be the same site: same last two host labels AND the same
    renderer process (Chromium keeps two registrable domains apart by the public suffix list, so
    alice/bob.github.io fail). So idmsa.apple.com inside appstoreconnect.apple.com is allowed; another
    company's frame, or a real form inside a foreign page, is not. Sandboxed, srcdoc, data: and http never.
  - **Agents**: hidden for 30 s after any browser tool in that chat, while a `computer_*` tool runs and
    for 30 s after it, and while sealed. If a tool touched the page since our last load, it is loaded fresh (popups closed) before the
    fill. Computer use may not press it (`setNativeRefusedRegion`).
  - **The hold** (`main/login-hold.ts`): one per filled page, a user name alone included. While any page of
    a chat is held (any tab), browser tools on that chat and `sign_in` are refused; while any page of any
    chat is, every `computer_*` tool is. Storage keys holding the password are removed meanwhile. It ends
    when the top page became another document that has loaded and does not say the password back
    (`main/login-echo.ts`: plain, URL-encoded, JSON, base64, hex, HTML-escaped, each reversed, in every
    frame's text, attributes and fields; a plain word, or what the page said before the fill, only as the
    value of a field). Left alone for 2 min (keys, presses and the wheel count, mouse moves do not), or its
    tab closed, the page is emptied and loaded fresh when an agent asks; if nothing comes (204, a download) or it says the password again: about:blank.
    A page the person has written in (outside its sign-in fields) is never loaded over: it stays held
    until they go on.
  - **Going back**: Chromium keeps a page's field values with its place in the history, a password too once
    "Show password" made it a text field, and puts them back on `history.back()`. So before the hold ends
    the filled page's places (every in-page and frame step) leave the history, with any other entry whose
    page state has the password; last, in one go with letting go. Second layer: the filled field gets
    `autocomplete="off"`. The person's Back therefore skips the sign-in page.
  - While a pop-up opened by the page is open, Electron starts no preload in the page's frames: no offer there.
  - What the hold cannot see: a site that shows the password later than its first loaded page (added by a
    script afterwards, on a later page, in an answer to a request the agent makes), or changed some other
    way. Tools' text still goes through `scrubForAgent` (plain and encoded forms, not reversed).
  - **Form target**: every submit button that belongs to the form is judged, also one elsewhere on the page
    (`form="…"`, image buttons), here and in `sign_in`; one that sends to another site and nothing is filled.
  - **Cost**: the page's fields are looked through on focus and once a second, never on a key or a scroll;
    where nothing can be offered main tells the frame to stop looking (`logins:rest`).
  - Not covered: sign-in popups, the person's own browser, forms in shadow DOM, 2FA codes.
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
- **Phone**: a login ask reaches it with its whole card; Allow once is signed after Face ID (keys.md, "Answered from the
  phone"). "Always" stays on the Mac. An app from before shows the notice ("Sign-in approval: answer on your Mac");
  `approval.answer` and `resolveGate` refuse any phone answer for it (`gateIsLogin`).
- **DevTools in the person's browser**: `devtoolsIn` (external-browser.ts) on `Target.getTargets`;
  checked on real Brave (DEVTOOLS_REAL=1 `devtools-detect.test.ts`).
- Tests: `shared/logins.test.ts`, `main/login-vault.test.ts` (rollback), `main/login-fill.test.ts`, `main/totp.test.ts`,
  `main/peer-pid.test.ts` (real curl vs this process), `main/login-disk.test.ts`, `main/devtools-detect.test.ts`,
  `approval-routing.test.ts` + `companion/push.test.ts` (phone),
  `computer-tools.test.ts` (held while sealed); e2e `e2e/logins.spec.ts` (local test site: every refusal,
  a sign-in while the agent hammers every tool, popup, SPA, beforeunload, DevTools, page-bound grant,
  hand sign-in offer, then a grep of userData and the app's output for every secret in every form;
  SHOTS=<dir>); real data `e2e/logins-real.spec.ts` (COVE_PERF_DATA, LOGINS_SHOTS, LOGINS_PROJECT).
  The person's offer: `shared/login-offer.test.ts`, `main/login-hold.test.ts`, `main/login-echo.test.ts`, `e2e/logins-hand.spec.ts` (planted
  frames, agents against the offer and the filled page; SHOTS), `e2e/logins-hand-real.spec.ts` (data copy and
  Apple's public page, nothing filled; COVE_PERF_DATA, HAND_SHOTS).

- **HTTP browser authentication (2026-12-30)** is separate from saved-form logins. Its native
  prompt cannot be filled with `sign_in` and does not offer a save; form-origin, target and
  approval rules are unchanged. The browser tools' wrapper (mcp.ts) scrubs its
  password for its own chat only, and its hold joins the computer-use seal. See
  [Browser username/password challenges](links-and-the-agents-browser.md#browser-usernamepassword-challenges-2026-12-30)
  for the boundary, checks, miniature preview behavior and remaining security-review limits.
