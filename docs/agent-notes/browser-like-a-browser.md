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
  command line "Sign in yourself" starts the browser with (the person signs in by hand there). There the page is still
  loaded as typed, so `document.URL` holds it: `browser_evaluate` and console lines lose the page's own login
  (`withoutOwnLogin`), but a script that re-encodes it first can still read it.
- The typed login answers only the page's own address (followed inside its site, not to another), never a frame, and goes
  when that load ends: opened, failed, stopped or a download.
- An address that does not parse (`http://user:a#b@site/`) is not logged. Left as it is: with nothing or only digits before
  the `#`, `/` or `?` it is a valid address of another host and cannot be told apart.
- `pane-debug.log` and `.old` are cleaned at the first line of a run. Titles lose only http and https logins.
- **Traces left**: copies of old rows can stay in unused parts of `cove.db` (seen from about 100 cleaned rows, and any
  older free space), and in the window's localStorage files until Chromium compacts them. No tool shows them; reading the
  files does. No compaction at launch, on purpose.
