# The mini browser of an opened agent (2026-12-07)

"maybe we can also show mini browser version floating when agent is browsing?" An agent opened in the
Conductor never shows its page (the docked chat has no panes), so while its agent browses, a small live
picture floats at the bottom right of its chat, above the message box (`components/MiniBrowser.tsx`,
`mini-browser.css`, rules in `shared/mini-browser.ts`). Mounted by EasyChat inside `.easy-transcript`
only when docked (`inDock`).

- **Browsing** = the agent's latest browser call: `browser:activity` (automation.ts `signalActivity`,
  built-in pane and the person's own browser alike) → store `browsingAt[chat]` (at most once a second).
  It counts for 60 s after the last call while the turn runs or a permission waits (the web-content
  guard pauses right after a page was read), 6 s once it ended; then it fades out (400 ms).
- **The picture**: `browser:peek` (automation.ts `peek`): URL, title and a JPEG of the visible page drawn
  at the thumbnail's size by the page's own renderer (CDP `Page.captureScreenshot` with clip scale), so
  main never decodes a full frame. Never creates a pane or a tab. A hidden pane is parked with
  `holdCompositing` (lets go 4 s after the last picture). Pictures only while the window is visible AND
  focused (an attached view can bring the app forward); out of front only the address and title.
  `COVE_E2E_PEEK=1` (unpackaged only) takes pictures in a quiet run. Every 1.5 s while the agent touched
  the page in the last 8 s, 5 s otherwise, nothing while folded or the window is hidden.
- **Never detach a pane's debugger in the middle of a picture** (2026-12-19, "sometimes this happens": the big
  browser showed Google's sign-in as a 248px thumbnail in its top-left corner, the rest white). The clipped capture
  works by emulating the thumbnail on the live page for a moment; a debugger detach in that moment leaves it on until
  the page reloads (a resize does not heal it; a capture without a clip or a navigation is safe). Every detach of ours
  (Stop browsing, the Google sign-in hand-off) goes through `main/capture-guard.ts` `detachWhenCaptured`, and the peek
  runs inside `trackCapture`. Tests `main/capture-guard.test.ts`; real app `e2e/peek-detach.spec.ts` (PEEK_SHOTS,
  COVE_APP_OUT: the build before the fix leaves the page 248x159).
- The chat keeps room under its newest message (`--mb-room`, the mini's measured height); under 480px of
  chat the mini is 184px wide. The – folds it to a pill, kept per agent (localStorage
  `cove.miniBrowser.folded`).
- **A click shows the page big** (2026-12-14, "it should not go to the single agent view, it should
  just open big browser" + "modal mode of the agent and browser"): never the agent's full chat. The
  store's `dockBig` (= the docked chat; cleared with the dock) turns the SAME docked desk into a modal
  over the whole window (ChatDesk `big`, `dock-big.css`: fixed, below the traffic lights, its page left via
  the normal `BrowserTabs` / `ExternalBrowserPane`, the same mounted EasyChat right at
  `clamp(380px, 34%, 520px)`, a header with the title and ✕), never a second chat. WorkspaceView
  draws the backdrop and owns Esc (capture; not while a menu/lightbox is open or the box has text);
  ✕ and a click on the backdrop close it too. Native views: Main's own page or simulator get
  `visible=false` while it shows (`underBig`), the pane's own "close preview" ✕ is hidden (it would
  close Main's), SessionInspector's live slot-follow skips `.dock-big`, and the HTML overlay lock
  still covers the modal's page for a lightbox or menu. **The page fills its area** while big
  (`forceFill` on BrowserTabs/BrowserPane: viewport 'none' without touching the saved
  `viewport:<pane>`, so the agent's own mode, usually the "desktop" card, is back on close; a mode
  picked inside the modal wins). **Esc from the page**: a native view keeps its keys from the app, so
  WorkspaceView tells main which pane is big (`browser:big`) and the page's `before-input-event`
  (browser.ts) turns a plain Esc into `browser:big-esc`, which closes the modal. **A compact top bar** (2026-12-14, "the url bar should dominate right?"):
  in the modal the header is 32px, the tab row and toolbar slim (24px icon buttons, 20px screen-size
  buttons, the zoom as small text), so the chrome above the page is 91px (was 113) and the address takes
  over half the toolbar (62% at 1440); under 720px of toolbar (`narrow` in BrowserPane) the screen-size
  switch and zoom give way to it, all in `dock-big.css`. The mini hides
  while its page is big. Real data: `e2e/mini-browser-real.spec.ts` (one page view, inside the
  modal's `.browser-host` and filling it, left of the chat, at 1440/1100/900; the same transcript
  element before and after; Esc / ✕ / backdrop back, Esc on the page (its before-input-event; a
  `sendInputEvent` key skips that event); the saved viewport unchanged; fold still works;
  `*.layers.json` → `scripts/_compose-layers.py`, the page drawn by CDP `Page.captureScreenshot`,
  since a hidden test window's `capturePage` of a view is blank). In a quiet run main's focus guard
  keeps pages out of the unfocused window while an agent browses, so the spec measures the page
  after the stand-in's turn.
- **The header icon opens the agent as the same modal** (2026-12-15, "when i click open, it should open modal as well so i can go back to conductor easily"): SessionInspector's icon ("Open big", no longer the full chat) calls `setDockBig(chatId, hasPage)`; `dockBigPage` says whether the page sits beside the chat (the agent has a `browsingAt` or a saved `paneUrl`) or the chat is alone (`.chat-only`: centred, ~920px). The modal header has a Full screen button (`dock-big-full`) that does what the icon used to: closes the modal and `selectChat`. ⌘⇧O (`cove:agent-full`) still opens the full chat directly. Real data: `e2e/agent-open-modal-real.spec.ts` (COVE_PERF_DATA, AGENT_MODAL_SHOTS, AGENT_MODAL_PROJECT).
- **The card**: `BrowsingHint`: "🌐 Browsing" at the start of row 2's live line on an open card (the hover
  toolbar covers row 1's end), a globe beside the title on a slim row and in the compact column.
- Cost (real data, 17 agents, a page every 4 s): the app's processes 0–6 % of a core more with the
  mini shown than folded (main ~1.5 %, renderers 1–2 %, GPU 1–3 %), nothing when folded or not browsing.
- **Live signal** (2026-12-11, "show that it is browsing"): while the turn runs and a call was in the last 8 s (`isActingNow`), a pill over the picture's bottom left with a pulsing green dot and what the agent does (`browseAction` of its newest tool call: "Clicking…", "Reading the page…"), the picture's border turns green; gone when it stops. e2e `MINI_SIGNAL_ONLY=1` (active + idle shots).
- The phone does not mirror it yet (on the board).
- **The opened agent fits its column** (2026-12-07, "why does the browser cut?"): Main's dragged width
  (`chatPx`) was capped by CSS at `100% - 360px` (the list's room), but an opened agent keeps
  `openPaneMin` (~482px), so at 1440 with the person's 337px sidebar the pane and the mini ran ~100px
  past the window. While an agent is open ChatDesk caps Main at `100% - openPaneMin` (never under
  CHAT_MIN; `mainAside` below that); the dragged width comes back when the agent closes. The mini is
  also capped to its chat (`max-width: calc(100% - 28px)`). The real-data spec's `fits` checks the
  pane inside the window and the mini inside its chat at every width (MINI_WIDTHS, MINI_EXPECT_FIT=0
  to record an old build).
- Tests `shared/mini-browser.test.ts`; real data `e2e/mini-browser-real.spec.ts` (COVE_PERF_DATA cloned,
  MINI_SHOTS, MINI_PROJECT; a stand-in agent calls the real browser tools over MCP; MINI_LIVE=1 runs a
  real Claude for the picked agent only, everything else stays a stand-in so the copy's agents never
  wake real processes in real folders; COVE_APP_OUT + MINI_LAYOUT_ONLY=1 measures an older build).
