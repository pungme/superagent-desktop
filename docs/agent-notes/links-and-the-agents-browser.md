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
