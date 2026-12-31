# The browser, like a browser (2026-12-30)

"can we improve our browser to be up on par with real browser please". The gap list with what is built, missing and
waiting for a decision: `.superagent/browser-parity/GAPS.md`. e2e: `e2e/browser-parity.spec.ts` (local pages; BARS_SHOTS=<dir>).

**One way to make a page.** `makePane` (main/browser.ts) makes both the person's page and the hidden one an agent works in,
because the window shows that same page when the chat is opened. Add page wiring there, never in only one of the two. A
sign-in window from a page nobody sees stays hidden until that page is on screen (`unseenPopups`).

**What a site may use** (`shared/site-permissions.ts` rules, `main/site-permissions.ts`). Without a handler Electron says yes
to everything. Location, notifications, reading the clipboard, the microphone, changing a file, opening another app: asked
in a bar above the page. Camera, screen, devices: refused. Asked only for the top site of a page on screen; hidden pages,
frames of other sites and pop-ups get a no. Answers are in the sealed settings (`browser:site-permissions`); only the app's
window can answer, not in the first 500 ms, and the bar is `data-agent-off`. Electron has no "would ask" state, so a site
that only looks sees "denied" until the person allows it. The lock in the address bar changes an answer and clears a site.

**Bars** (`BrowserBars.tsx`) are in the flow between toolbar and page: nothing can be drawn over a native view.

**Links and tabs.** The person's click on a new-tab link opens a tab beside theirs (`BrowserTabs.tsx`); an agent's click still loads in its page
(its tools stay on one tab). `personActedIn` tells them apart. The keyboard goes with the tab (`keyboardMoves`): left with the
old page, the next ⌘W closed that one. Page keys (`browserKey`) work only while the page has the keyboard.

**Downloads** (`main/page-downloads.ts`, rules and words `shared/page-downloads.ts`). The person's click saves to Downloads at once. A program, an agent's click or a page
on its own waits as a row; until the yes it is only `<userData>/browser-downloads/<id>.part`. Files get macOS's quarantine
mark (Electron sets none). A program is never opened from the row.

**Full screen** (`goFull`). `disableHtmlFullscreenWindowResize` is on; the page fills our window and the window the screen, for the
person's click only. A line drawn by us names the site; Esc always leaves; a question for the person leaves it first.

Test trap: `BrowserWindow.getAllWindows()[0]` is the newest window, so an open pop-up takes the main window's place.

## An address typed with a name and password (2026-12-31)

`http://name:password@site/` signs in and is kept without them. `main/typed-login.ts` (`loadAddress`) loads the bare
address and lets the name and password answer that site's own question once, for that load; loaded as typed, the page and
`browser_evaluate` read them back (document.URL, navigation.entries(), performance entries). Everything that shows, saves,
logs or tells an agent an address also takes them out (`shared/bare-address.ts`): pane state, `browser:create`, peek, tool
answers, `paneLog`, history, `browserUrl`, saved tabs. Older rows are cleaned at launch (`main/bare-store.ts`: history,
workspaces, the `kv` mirror; `lib/saved-addresses.ts` for the window's localStorage, before it is copied to `kv`). No row
is ever removed: where the bare address is in history already, the cleaned row gets an empty `#`. Known: a site already
signed in to keeps that sign-in, so typing another name for it has no effect until a restart. Tests:
`typed-login.test.ts`, `bare-address.test.ts`, `bare-store.test.ts`, `e2e/address-passwords.spec.ts`.

After the review (same day):
- **Brave, Chrome, Edge** report the whole address over CDP although `location.href` leaves the login out. Cleaned where it
  leaves `external-browser.ts`: the tab list (every chat sees it), the address over the live picture, a failed load, the
  command line "Sign in yourself" starts the browser with (the person signs in by hand there). How the page itself
  is kept from telling it: next section.
- The typed login answers only the page's own address (followed inside its site, not to another), never a frame, and goes
  when that load ends: opened, failed, stopped or a download.
- An address that does not parse (`http://user:a#b@site/`) is not logged. Left as it is: with nothing or only digits before
  the `#`, `/` or `?` it is a valid address of another host and cannot be told apart.
- `pane-debug.log` and `.old` are cleaned at the first line of a run. Titles lose only http and https logins.
- **Traces left**: copies of old rows can stay in unused parts of `cove.db` (seen from about 100 cleaned rows, and any
  older free space), and in the window's localStorage files until Chromium compacts them. No tool shows them; reading the
  files does. No compaction at launch, on purpose.

After the second review (same day):
- **The page in Brave, Chrome or Edge** is loaded with the bare address too (`ExternalPage.loadURL`); the login answers its
  site's question over CDP (`Fetch.authRequired`), for the page only, once, never a proxy, another site or a frame. Before
  an agent's step a tab WE opened that met such an address another way (a link, typed by hand) starts afresh on the same
  page without its old entries (`shedLogin`, `Page.resetNavigationHistory`). **A tab the person opened is never cleared**:
  it would lose its Back button. There, only the second line stands.
- **The second line** (`main/seen-logins.ts`): every login met in an address, until the app quits (memory only, the last
  200), is taken out of every tool's text answer: the pair always, also encoded. The password alone goes everywhere only
  when no ordinary text would hold it (over 12 characters, or 8 and more of two kinds). A short or common one ("admin",
  "1234") goes only where it is a whole quoted value or a line of its own: else a page about an admin area would lose its
  words, and the gaps would tell the password. So in a person's own tab a script can still get a weak password inside a
  longer text, or any password letter by letter. A picture has no text to clean: the browser's error page for such an
  address is not photographed.
- **`name:password@host` without http://** is an address (`typedLogin`), and no search has a login in it (`bareSearch`: the
  bar, and "Search Google for" in the page menu). Searches saved before are cleaned like the addresses, only the login
  leaving (`bareSearched`). Not recognised: a password with a space in it.
- The page's address comes from its first `did-start-navigation`, as the browser spells it (`|` is `%7C`).
- `e2e/address-passwords.spec.ts` blocks every outside address (`OFFLINE`) and puts a stand-in in place of all three
  browsers. Keep both: a probe without them sent a made-up login to Google.
