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

**Return in the agent's browser** (`pressKeyInner` in `main/automation.ts`, 2026-12-31). `browser_press_key Enter` sent the key without its
character, and a page acts on the character: Return in a field sent no form and Return on a button pressed nothing. It carries it now, as
Space did. So for every agent Return can send a form, order or delete, just as `browser_click` on the button can; nothing new asks first.
Ship check holds Return to its own rule (`guardReturn`, on its own branch) and does not need this. Test: "Return does what it does for a person" in `e2e/browser-tools.spec.ts`.
