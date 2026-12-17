# Button audit — Superagent desktop, origin/main 7f9e8887

Read-only: no code changed, no commits, no release, no ticket changes. #497 owns the sidebar-toggle bug and was not touched.

## Verdict in one line

Most controls work. I found **one real functional break** (composer Attach / Mic / Send unreachable when two panes are open), **one dismissal gap** (Connect agent picker ignores Esc and click-outside), and **one inconclusive** (usage popover dismissal). Several controls could not be exercised for real. The list is at the bottom, and it matters: **I did not click on the real screen and I did not test the simulator on cards.**

## How it was run (and what that can and cannot prove)

- Production build of origin/main (`electron-vite build`, 7f9e8887) in my own worktree, on a clone of the real data copy (`data_copy`, 20261217-100303; the live `cove.db` was never opened). 18-agent Conductors, thousands of messages.
- The `computer_*` tools were blocked for most of the session (hung after the restart, then a macOS keychain prompt from my first launch without `--use-mock-keychain`; every later launch used `--use-mock-keychain --password-store=basic`). Per your later instruction I used a hidden-window Playwright run (`COVE_E2E_QUIET`, one app copy at a time, quit after each) with **real mouse events at each control's centre** (`page.mouse.click`).
- **Limit:** Playwright's mouse events are injected into the page. They do not go through macOS's own title-bar drag handling, so they cannot reproduce "a drag region eats a real click" (the #497 class of bug) on their own. To cover that, every control was also hit-tested at its click point for (a) something else on top, (b) `-webkit-app-region: drag` in the chain, (c) `pointer-events: none`, (d) zero size. No control was under a drag region in any state scanned (see below), including the title-bar row with the sidebar hidden. That is evidence, not proof, for the Mac.
- Window was 1280×800 (the app's default). The composer finding depends on that width.
- Scripts and logs: `.superagent/button-audit/*.mjs`, `run*.log`, `b*-light.json`. All screenshots: `shots/`. Pictures of broken controls, light and dark: `pictures/`.
- Two early sweeps (click every element by index) were discarded: clicking Hide sidebar, Recents and Conductors toggles persists in app state, so later indexes shifted and produced false "covered" / "vanished" rows. The results below come from state-by-state runs that reload to a known state.

## Broken, most severe first

| # | Control | Verdict | Cause (one line) | Pictures |
|---|---|---|---|---|
| 1 | Composer **Attach, Mic, Send** in a Conductor chat when **Files + Todo** or **Files + Terminal** are open | **BROKEN** (clicks hit the agents list instead) | The chat column is squeezed to ~430 px and its right end (x 1071–1179, y 746) sits under the agents list column (`.cd-list.compact`), so `elementFromPoint` returns the list, not the button. One pane alone, or Todo + Terminal, is fine. Plain chats are fine. Reproduced in light and dark at 1280 px; wider windows may not show it. | `pictures/1-…files+todo-{light,dark}.png`, `pictures/1b-…files+terminal-{light,dark}.png` |
| 2 | **Connect agent** picker ("Chats not connected to the Conductor") | **Works to open and close by clicking the button again; Esc does not close it and a click outside does not close it** | No Esc / outside-click handler on the picker. Minor. | `pictures/2-connect-agent-esc-{light,dark}.png` |
| 3 | **Usage popover** (bottom bar, "How much of your allowance is used") | **Inconclusive** | Stays open on Esc, on a second click on the button, and for the run's following click elsewhere. It may be a hover popover that my pointer kept open; I could not separate that without the real pointer. Re-check by hand. | `pictures/3-usage-popover-esc-{light,dark}.png` |

Nothing else was broken. Flags the scans raised that I checked and ruled out: sidebar rows and cards clipped under the footer (scroll-clipped, not a bug), hover-only buttons at opacity 0 (Conductor ⋯, message Pin/Reply/Copy, card actions: all reachable once hovered), disabled Send on an empty composer, disabled "Run now" on Routines (not investigated why).

## Control by control

Works = a real click at the centre did the expected thing (menu opened, pane toggled, view changed, state changed). "Reachable" = hit-test clean but the click was not performed (safety / native dialog).

| Area | Control | Result |
|---|---|---|
| Title bar / toolbar | Files, Todo, Terminal, Browser (open and toggle back, each) | works |
| | Mac status popover | works (closes on Esc) |
| | Connect agent | works (see #2) |
| | Conductor title menu (settings, remove) | works (closes on Esc) |
| | Show-sidebar arrow next to the traffic lights | **not a finding here**: with the sidebar hidden it is `no-drag`, nothing covers it, and a click brings the sidebar back in this build. #497 owns the real-Mac behaviour; I cannot see macOS's own drag handling. |
| Sidebar | Workspace switcher (+ Esc) | works |
| | Today, Routines | works |
| | Recents toggle / rows / "more" | works |
| | Conductors toggle, Start another Conductor (+), Conductor row, Conductor ⋯, Conductor cards (own and other Conductor; the other one opens its Conductor with the agent inspected) | works |
| | New chat (+), New incognito chat | works |
| | Project rows, project carets | works |
| | Hide sidebar | works |
| | Usage footer | opens; dismissal inconclusive (#3) |
| | Settings gear | works |
| | New tab, New group, Add a project, Close tab ×, "Show all N" | reachable; not clicked (Add a project opens a native folder dialog; the rest were not in a stable state in my runs — see "Not verified") |
| Settings | All 10 tabs (General, Agents, Statistics, Conductor, Skills, Connections, Logins, Phone, Keyboard, Advanced) | works |
| | Appearance Light / Dark / Auto, accent swatches, Done | works |
| | Controls inside each tab | hit-test clean (nothing covered, no drag region); not individually clicked |
| Chat composer | Message field focus, model/settings button | works |
| | Send with typed text | works (message appears) |
| | Attach | reachable; the native file picker cannot be driven headless |
| | Mic | reachable; not clicked (microphone permission prompt) |
| | Pin message | works |
| | Reply, Copy | reachable on hover; Reply's effect (quoted reply in composer) was not confirmed |
| Agent cards | Open card, Show details, Keep going, Peek, Set state | works |
| | Delete agent | reachable; not clicked (destructive) |
| | Filter (All N select), search, Pull | filter reachable (native select popup); search/Pull only exist in the larger Conductors where my runs drifted — not confirmed |
| Right-hand panes | Files, Todo, Terminal, Browser open/close, alone and in pairs | work; pairs with Files break the composer (#1) |
| | Browser page sleep (ec63d2c8) | works: with a 4 s idle time, a hidden page's view was closed and reopened at the same address |
| Today / Routines pages | page controls | hit-test clean; Today "Send" disabled when empty (expected), Routines "Run now" disabled (reason not checked) |

## Recent commits you asked about

- **RAM unload and page sleep (ec63d2c8, 7f9e8887):** page sleep checked as above and works. Project unload/remount: the sidebar and Conductor views were whole and clickable on every reload in my runs, but unloading needs 10 minutes of a project hidden, so I did **not** exercise the "old project let go, then revisit" path. The author's spec for it is `e2e/revisit-theme-real.spec.ts`.
- **Quieter approvals (9ba9c9e6):** a policy change with no button of its own. No approval card was live on the copy, so the Allow/Deny buttons were not exercised.
- **Simulator on cards (dd09c934), floating preview and modal:** **not tested.** The copy holds no running simulator, so the card thumbnail (`SimThumb`) never rendered and its modal (click, Esc, backdrop, shrink, close) could not be opened. I read the diff: handlers are wired (`onClick → openSimModal`, Esc and backdrop → shrink, close). Needs a run with a booted simulator.

## Not verified (list so nobody assumes)

Simulator thumbnail and modal; approval card buttons; Mic; Attach's native picker; Add a project's folder dialog; Delete agent and other destructive buttons (probe only); native select popups; the agent search box and Pull button in large Conductors; the effect of Reply; New tab / New group / Show all N chats / Close tab × in a clean sidebar state; the individual controls inside Settings tabs; project unload then revisit; the real macOS drag-region behaviour (needs the real pointer, blocked here).

## Broken controls, most severe first (for routing)

1. Composer Attach / Mic / Send covered by the agents list when Files + Todo or Files + Terminal are open in a Conductor chat at 1280 px. Owner: whoever owns the Conductor layout / pane widths (`cd-list compact`, composer column). Reproduced light and dark.
2. Connect agent picker does not close on Esc or click outside (closes only via its own button). Minor.
3. Usage popover dismissal: inconclusive, needs a by-hand check.

Not routed: #497 (sidebar toggle) already has an owner.
