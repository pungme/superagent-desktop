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

**An opened PDF or picture** fills the pane whatever the screen size: that is `docMode`, part of `viewport` in `BrowserPane.tsx`, so the
toolbar leaves the card and stands above it. Never let only the page know (a ref did): from August to 2026-12-31 it lay over the address,
Back and ✕. A picked screen size holds for that document. A frame shrinks the page by its zoom; a pane that
fills its place again drops that (`browserLeaveFrameZoom`). Pages are in no window screenshot: use `layers()` in the e2e below.

**Zoom.** The person's is one per site (host, or a local file as a hash of its path; clearing a site takes it along), kept by main (kv `browser:zooms`, `shared/page-zoom.ts`): a tab that moves takes
the next site's, every chat on it says the same. A screen frame's scale is noted per pane (`frameScale`) and never becomes the person's.
An incognito chat reads that list but its own
zooms stay in memory (`incognitoZooms`) and go with the chat. Never read zoom back from Chromium: it has one per site, frames included. `holdZoom` puts the meant one on a page when it is shown, navigates
or another page goes; never on a hidden page, which would change the one on screen. Two pages of one site on screen AT ONCE (split), one of them
framed, still share it: Electron has no zoom per page. A PDF is zoomed by Chromium's own viewer: the buttons call it (`main/pdf-zoom.ts`),
the toolbar says Fit and no number (it changes inside the viewer too), and shows no zoom when the viewer does not answer. Test: `e2e/browser-zoom.spec.ts`.

**A narrow toolbar.** The site button stays at every width, so under 300 px forward and ↗ go (`tiny`) and the buttons stand closer: the address had
33 px left, and none in the smallest window. Real clicks and keys inside a hidden copy: `e2e/browser-guards.spec.ts` (GUARD_SHOTS).

**History and bookmarks** (2026-12-31; rules `shared/browser-library.ts`, store `main/browser-library.ts`, panel `BrowserLibrary.tsx`, star `BookmarkStar.tsx`,
opening and going there `lib/browser-library.ts`). ⌘Y, ⌥⌘B, ⌘D (menu bar), the site button's and the page's menus, the toolbar's clock, ⌘K. `history` is one row per address
(suggestions, the new tab's list); `history_visits` is each visit (days, clearing a time): change both through `removeVisits` / `clearHistory`. A pane that already stood on a
page makes no visit, and a new title only updates a row that exists, or a page just removed would come back. A visit counts when the page is there
(`arrived`), not while it is on its way. Addresses go through `savedAddress`: no user name, password or `#access_token` / `#id_token`. `ensureBrowserLibrary` is one transaction and
cleans and shows, at every start, what an older version wrote in between.
`mayKeep(paneId)` is asked on every write from a page and says yes only to ids it knows: a chat that is there and not incognito, a project, an open tab of the Computer. It asks `namesIncognito`
first, so also after the delete. An incognito chat has its own pane, never the Computer's tabs (`drivesComputer`, incognito-chats.md); under that is a second net, `keepTabPrivate`:
nothing from a marked `dtab-…` is saved until it is closed (the list `browser.privateTabs` is main's own in `shared/kv-owned.ts`, or the window's stale copy comes back over it).
`mayStartWith` guards a project's `browserUrl` the same way. An incognito chat reads neither list: no "Most visited" on its new tab, nothing kept in its address bar's suggestions. The new tab page is a page an agent can read, so it holds no list: the window draws the most visited over it
(`NewTabPage.tsx`, the look of `EMPTY_PAGE` twice; both fill the pane at normal size, the frame setting is for websites and kept meanwhile). An agent's picture of its tab is the page alone. In its pictures of the screen (screenshot, zoom, window, the dot's glance) what lists visited or kept pages is greyed out:
put `<Unseen />` inside any new such list (never the attribute by hand, and no `title` tooltip: the system draws those outside it). The window tells main when a list opens and when the last closes, and
notes their places at every frame while a picture is taken (`markUnseen`, agent-guard.ts; `watchLists`, main/self-guard.ts; `watchOwnLists`, computer-use.ts), so one that comes, goes or moves meanwhile is covered. A window
that does not answer is grey only when a list was open or nothing is known of it. The address bar is off limits and covered while it offers or completes from history, and main answers no such search while an agent acts in our window (`agentActing`). Agents get neither: no tool, no kv
row, the panel is `data-agent-off`, and a data copy goes out without `LIBRARY_TABLES`. The star is in the address field; under 360 px, and while an agent's Stop is there, it is not:
the menus and ⌘D open the same card. Import from another browser: only written up, `.superagent/browser-parity/IMPORT.md`. Tests: `main/browser-library.test.ts`,
`e2e/browser-library.spec.ts` (LIBRARY_SHOTS; no clicks or keys in it).

**Bars** (`BrowserBars.tsx`) are in the flow between toolbar and page: nothing can be drawn over a native view.

**Links and tabs.** The person's click on a new-tab link opens a tab beside theirs (`BrowserTabs.tsx`); an agent's click still loads in its page
(its tools stay on one tab). `personActedIn` tells them apart. The keyboard goes with the tab (`keyboardMoves`): left with the
old page, the next ⌘W closed that one. Page keys (`browserKey`) work only while the page has the keyboard.

**Which tab stands for a chat** (`shared/chat-tabs.ts`, `chatTab`): its first tab, or when that is closed the one in front. Opened files and
addresses, chat links, previews, the file's chip, ⌘R, the pane's ✕ and the phone all go by it: `BrowserTabs` gives that tab `standsFor`, main asks
`standingTab` / `agentChatTab` (`main/chat-browser-tabs.ts`), which remember a chat's tabs while it is off screen and learn the saved ones at the start
(`lib/chat-tabs.ts`). Never send anything to "<project>::<chat>" as if it were a page: on 2026-12-31 files opened after the first tab was closed
went nowhere. An opened file brings its tab to the front and loads once (`handledPreviewSeq`), not again in the next tab that stands in.
`browserNavigate(id, url, restore)`: only a restore gives way to a page the agent opened in the last 3 s. Before, a file opened just after it was
dropped without a word. With the app behind others a page appears about 2.5 s late, on purpose (`withoutStealingFocus`); a hidden test is always behind.

**Downloads** (`main/page-downloads.ts`, rules and words `shared/page-downloads.ts`). The person's click saves to Downloads at once. A program, an agent's click or a page
on its own waits as a row; until the yes it is only `<userData>/browser-downloads/<id>.part`. Files get macOS's quarantine
mark (Electron sets none). A program is never opened from the row.

One click or key is one download (`createGestures`; a held key is still one, and so is a click that opened a tab): what else the page
starts asks. No press known (`main/tab-openers.ts` says null): it asks, never "now" instead. At most 8 open per page and 24 in all, but
what only waits for a yes in other pages never blocks a file the person clicked. What is refused shows as one line, first in that page's list.
A closed tab ends its page (`browser:destroy`) and what waits or is paused there (`closePaneDownloads`); a download the person agreed
to runs on, shown in the tabs left in that browser (`browserOf`), where it can be stopped. **A chat's first tab has the chat's own id**, so
`browser:destroy` means one tab only; a deleted chat is `browser:destroy-workspace` with "<project>::<chat>" (on 2026-12-31 one message did
both and closing the first tab ended them all). A page that sleeps or is revived keeps its rows (`closePane`). Both in `e2e/browser-closed-tab.spec.ts`. "Save As…" (`saveTo`) belongs to its page and one download, ends
when the page goes elsewhere or after a minute, and replaces nothing until the file is whole and marked. No mark: not kept, and the row says why.

**Who may call** (`main/pane-caller.ts`). Every channel about a pane, reads too, answers only the main frame of the window that pane is in
(`speaksFor`), and looks at its arguments. A new channel does the same; `main/browser-guards.test.ts` calls the real handlers.

**This Mac or a site** (`shared/site-address.ts`): `connectionOf` reads the parsed host name, for the lock, the site menu and pop-ups alike.
Never test how an address begins. The lock stays at every width: it is the one way to a site's permissions.

**Pop-ups** (`main/popup-window.ts`). The window's own page is our bar with the site's address (host and path, never the part after "?"); the
site is a view under it. Made through `createWindow`, so Electron sends no `did-create-window`; that listener only closes a window without a bar.
For a Shift-click Electron hands over no page and loads nothing: we make the view in the browser's session, wire it, then load the address.

**Find words** (`lib/find-words.ts`) are kept per project.

**Full screen** (`goFull`). `disableHtmlFullscreenWindowResize` is on; the page fills our window and the window the screen, for the
person's click only. A line drawn by us names the site; Esc always leaves; a question for the person leaves it first.

Test trap: `BrowserWindow.getAllWindows()[0]` is the newest window, so an open pop-up takes the main window's place.

**Return in the agent's browser** (`pressKeyInner` in `main/automation.ts`, 2026-12-31). `browser_press_key Enter` sent the key without its
character, and a page acts on the character: Return in a field sent no form and Return on a button pressed nothing. It carries it now, as
Space did. So for every agent Return can send a form, order or delete, just as `browser_click` on the button can; nothing new asks first.
On a page with a guard (`guardReturn`, Ship check) key and character stay apart: `rawKeyDown`, then
the guard looks at what has the focus, then the character only if it says yes. Never one `keyDown` with text there: it sends before the guard looks. Test: "Return does what it does for a person" in `e2e/browser-tools.spec.ts`.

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
  site's question over CDP (`Fetch.authRequired`), for the page only, once, never a proxy, another site or a frame.
- **An agent reads no page there whose address or history holds a login** (`ExternalPage.refuse`, before and after each
  step), because a script could spell it letter by letter. A tab WE opened that met such an address another way (a link)
  starts afresh on the same page without its old entries (`shedLogin`). **A tab the person opened is never cleared**: it
  would lose its Back button. The agent gets the same page in a tab of its own (`ownCopy`). The answer to a sent form is
  not loaded again: the agent is told, and goes on with browser_navigate.
- There is **no list of passwords seen**, to be hidden from answers. There was one (`seen-logins.ts`): it hid ordinary
  words in every chat, a page could choose which, and the gaps told a guesser the password.
- **A load ends with its own page, or the one that page moves on to by script** (`ExternalPage.go`, by `loaderId`). It used to end with any page's load
  event, so the empty page before could end it, and the agent read that.
- **`name:password@host` without http://** is an address (`typedLogin`). Other words with a : and an @ or %40 anywhere
  after it (`maybeLogin`) go nowhere by themselves: the bar says so and offers Search Google Anyway, and **Sign In**
  where the site is certain (`loginIn`: name and password encoded, so no part of them can end up in the path). **A / ? # or
  \ before the last @ makes the site uncertain** (`MAY_END_SITE`, Z1): `joe:q#pw@a.test/x@b.test` sent the password to
  b.test. Then nothing is opened, no Sign In is offered, and the other button searches; such a password is typed encoded
  (`%2F`), or in the site's own sign-in. The notice shows `http://` when the login would go unencrypted. **It never
  tells the person to type http:// before it**: `http://joe:12345/pw@host` is an address of the site `joe`, saved and
  shown to agents. Every form is a row in `src/test/held-forms.ts`, and the spec presses what the notice offers for each.
  An address with a port and a later @ (`joe.smith:12345/pw@host`, `a.test:5000/img@sha`) is held too, with Open Anyway.
  That also stops `npm:react@18` and `error: cannot import @scope/name`; `site:x.com`, `mailto:`, a time and a web address
  do not count. "Search Google for" in the page menu and saved searches lose the login (`bareTitle`, `bareSearched`).
  What stays: `error:foo@bar.com` and `nginx:1.25@sha256.test` open as addresses, and `http://joe:12345/pw@host` typed
  whole opens as the address it is: nothing tells them from the other thing. Not cleaned: a saved search whose address
  has a space in the password.
- **Console, network list and dialogs** of such a page are not written down either (`ExternalPage.isUnheard`), since it
  can say its own address in any spelling. When a tab comes to one, all that was kept for the pane goes, because a line can
  come in before the browser names the address; an answer to such a page's request that comes in after it was left is
  known by its `loaderId`. Its title is not in the tab list. What stays: a page that sends the browser on to
  `/next?from=<its own address>` has put the login in the next page's ordinary address, which agents may read.
- The copy of a person's tab is used again when the agent picks that tab again (`copies`).
- The page's address comes from its first `did-start-navigation`, as the browser spells it (`|` is `%7C`).
- `e2e/address-passwords.spec.ts` blocks every outside address (`OFFLINE`) and puts a stand-in in place of all three
  browsers. Keep both: a probe without them sent a made-up login to Google.
- **History and the browser sign-in window**: a page agents are shut out of (`closed`) is no visit (`arrived` is false in
  `emitPaneState`); one opened with a typed login is kept without it (`savedAddress` / `savedTitle`, also a login that was
  searched for). `stripStoredPasswords` runs before `ensureBrowserLibrary`, which copies old addresses into the visits.
