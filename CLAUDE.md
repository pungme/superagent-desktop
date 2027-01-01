# Working in this repo

The Mac app. `app/` is the Electron project (main / preload / renderer); the
iOS companion and the relay are separate repos beside this one, so a checkout
of only this repo does not have them.

## Releasing — the version is the trigger, not the push

Pushing to `main` releases nothing on its own. A release starts when
`app/package.json`'s **version** changes:

1. bump `version` in `app/package.json`
2. write `app/notes-<version>.md` — the release script refuses without it
3. commit both and push to `main`

`.github/workflows/release.yml` then runs side by side: typecheck, the tests, the
Mac build (sign, notarize, staple) and the Windows installer. The files wait in a
draft release; the `publish` job makes it public in one call, and only when the
typecheck, the tests and the Mac build passed. Otherwise the draft is removed: use
"Re-run all jobs", not "Re-run failed jobs". All five secrets are set
(`MAC_CERT_P12_BASE64`, `MAC_CERT_PASSWORD`, `APPLE_ID`,
`APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`).

**The channel is the version, not a branch.** `1.9.1-beta.19` publishes as a
GitHub prerelease — the beta channel, which only clients opted into prereleases
see. A plain `1.9.2` publishes as latest, for everyone. Both come off `main`.

`cd app && npm run release` still does the same thing locally and is the
fallback if CI is broken. Never both for one version: they race for the same
tag (CI skips if the tag already exists). Locally you need
`source ~/.nvm/nvm.sh` for node, and `export PATH="/opt/homebrew/bin:$PATH"`
for `gh` — without the latter the script stops with "gh is not installed".

Notarization is an Apple round trip of several minutes. The script verifies
rather than trusting exit codes, and stops BEFORE publishing when something is
off, so a failure there has shipped nothing and a re-run is safe.

### Betas and stable both come off `main`

2.0.0 shipped as stable on 2026-10-22 and the `2.0.0` branch was merged and
deleted. A beta is a prerelease version (`2.0.1-beta.1`) bumped on `main`; a
stable is a plain version. If a long-lived branch is ever needed again, cut
from it with `gh workflow run release.yml --ref <branch>` (pushes to other
branches do not start a release); the script tags the commit it built.

## Setting up (onboarding, 2026-12-11)

"remove dot from onboard", "i should be able to skip", "onboard is way too long", "it should stay steady".
Two steps in ONE fixed frame (`components/Onboarding.tsx`, `onboarding-frame.css`): 1 Your agents (Claude Code,
Codex, Antigravity/Gemini with their real state from `envDetect`, Install / Sign in in place; ALWAYS shown, even
when one is connected), 2 The Conductor (`useConductorStep` in OnboardingConductor.tsx: start it for the first
project or choose a folder). The frame's size and place depend only on the window; header (step, Skip setup) and
footer (dots, Skip, secondary, primary) are the same elements on every step. One picture, `OnboardingExample`,
stays mounted and lights up the step's part (`data-focus`); the words cross-fade (old out 130 ms, new in after).
Return = the primary (not on a focused control, never on key repeat), Esc = Skip; focus is dropped on a step
change so a second Return cannot press the next step's button. Gone from setting up, reachable in place: the tour
(Settings → About, no dot slide), lid / computer use (Settings; computer use asks on first use), the dot
(Settings only), Apple Mail (the in-app `connections-offer` line, `cove.connectionsOffered` is no longer set by
setting up). e2e `onboarding-frame.spec.ts` (frame and footer measured per step at 1440x900 and 800x500, the
picture's element across the change, per-frame opacities; ONB_SHOTS=<dir>, ONB_REAL=1 for the Mac's real agents).

## What's new (2026-12-17, "add also intro onboard for new feature in whats new, like dot feature")

After an update a calm card in the bottom-left corner shows each new feature once (`components/WhatsNew.tsx`,
`whats-new.css`; entries and rules in `lib/whats-new.ts`). **Adding the next feature is one entry at the top of
`WHATS_NEW`**: a new `id` (never reused; "seen" is kv-free localStorage `cove.whatsNewSeen`), kicker, title, one or
two lines, a `scene` drawn in WhatsNew.tsx's `SCENES` (268x136, scaled to the card), an optional `action` ("Try it"),
`betaOnly` for features still behind the beta (shown only on a `-beta` build). × or Got it marks every entry of that
run seen; setting up for the first time marks all seen (App's onboarding `onDone`), so new people get the tour, not
this. It never blocks: no overlay, hidden while the tour or Settings is open, 2.5 s after launch, sized to the
sidebar and lifted above any message box it would cover (`placeCard`). Tests `lib/whats-new.test.ts`; real data
`e2e/whats-new-real.spec.ts` (COVE_PERF_DATA, WHATSNEW_SHOTS: light, dark, folded sidebar, Try it, Got it + reload).

## PR Auto-Fix guard (2026-12-18)

An auto-fix agent (`main/pr-autofix.ts`, rules `shared/pr-autofix.ts`) may not merge, change CI or reach past its
branch: `guardFixerCommand` refuses `bash -c` / `sh -c` / `eval`, the GraphQL merge, and `workflowShellWrite` any shell
write into `.github/workflows` (redirects, sed/perl -i, cp/mv/tee/rm…, git apply/checkout/restore…, interpreters);
`fixerBeforeWrite` refuses Edit/Write there. The armed fixers are kept in kv `prAutofix.fixers` (main-owned,
`setFixerStore` from index.ts), so a restart does not drop the guard. Still open (board): Codex / Antigravity tool
names, arming on a paraphrased brief. Tests `shared/pr-autofix.test.ts`, `main/pr-autofix.test.ts`.

## Finished reviews say what they found (2026-12-23, "What do u mean done but verdict fail")

A reviewer with a verdict stays in the Done group, but its cards read "Reviewed · problems found" (red,
`--review-problems`), "Reviewed · passed" or "Reviewed · passed with notes" (green), never "Done · verdict: fail".
Words and rules: `shared/review-words.ts`; pill / dot classes `stateTone`, tooltips `stateTip` (conductor.ts). The store
keeps "verdict: fail"; `agentStatus` sends "review found problems", so an older phone says "Done · review found
problems". A failed review also says "Sent back to #268" (`sentBackTo`), read from the author's messages after the
verdict (`findingsSentTo`) and left out when unknown. Tests `shared/review-words.test.ts`,
`main/review-sent-back.test.ts`; real data `e2e/review-outcome-real.spec.ts` (COVE_PERF_DATA, REVIEW_SHOTS).

## Split view (2.1)

Up to eight conversations in the window at once (`lib/split.ts` for the model
and maths, `state.ts` for the store slice, `SplitLayer.tsx`, `SplitsSection.tsx`,
`lib/split-drag.ts`).

- A chat's agent lives inside its mounted `<EasyChat>`; remounting it stops the
  agent. So `WorkspaceView` keeps ONE stable keyed list of `ChatDesk`s (one per
  mounted conversation) and split view only positions them. Never render a
  chat's desk from two places, and never move it between parents.
- The focused window's chat IS the active chat (`activeChatId`). One
  subscription at the bottom of `state.ts` keeps them in agreement: showing a
  chat that is in the split focuses its window, any other chat leaves the split
  (it waits under Splits in the sidebar). Do not add split checks to callers.
- `visible` means on screen; `focused` means keys, paste, dictation and menu
  commands go here. With a split several desks are visible and one is focused;
  a global listener that should fire once must gate on `focused`.
- Native views (browser, simulator) sit above the HTML and follow it by
  measuring; split view dispatches `cove:layout-moved` every frame while windows
  glide so they keep up. Anything drawn over them needs the overlay lock.
- A window narrower than `MINI_BELOW` shows its browser or simulator as a mini
  inside that window (`MiniPane`); the page is the desktop layout zoomed to fit.

## Simulator handoff (2026-12-08, "it confuses that the simulator is occupied")

#201 and #109 were finished yet held the iPhone simulator for ~8 h (owner kept 24 h, released only when the agent's
state was exactly Done or after 30 min, idle shutdown skipped any device a pane mirrors), and #202 got a bare "occupied".
Findings: `.superagent/sim-handoff/FINDINGS.md`. Now (`shared/sim-handoff.ts` the rules and words, `main/sim-handoff.ts` the work):
a holder is working / running a test (never taken from: the asker waits in a visible queue, "waiting for the iPhone
simulator, held by #201 (working)", also in the build-slot view as `simboot`) or idle / finished / closed (handed over at once,
a pane showing it does not hold it). `ownSim` in mcp.ts runs `waitForSimulator` instead of the old busy error; a turn end
with nothing running on the device releases it at once (`releaseAtTurnEnd`); `roomForBoot` no longer waits 3 minutes. Main's
state block lists each simulator with its holder and who waits (`simHoldLines`, FREE TO TAKE for a finished/idle holder);
`conductor_free_simulator` frees one now. Tests: `shared/sim-handoff.test.ts`, `main/sim-handoff-flow.test.ts` (3 agents, 1 iPhone;
SIM_HANDOFF_NAMES / SIM_HANDOFF_OUT for real names from a data_copy clone).
2026-12-22: "running a test" is read from the command (`shared/sim-commands.ts`), not from any `ps` line with the UDID: our own
`siminput` / `simfb`, greps and waiting loops do not count; an unknown program given the UDID counts only while the device is on.
A device that is off and unused goes even from an agent mid-turn, and so does one whose agent waits for the asker's device.
`siminput` exits by itself when its device shuts down. Tests: `shared/sim-commands.test.ts`, `main/sim-handoff-holder.test.ts`.
2026-12-25: a real line (`shared/sim-line.ts`). An agent that got no device keeps its place after the call ends (kv `sim.line`, 6 h)
and is told when it is its turn; the device is promised to it for 5 minutes. `sim_list_devices` never waits. **A device its
agent has not touched for ten minutes goes to the next in line** (`UNUSED_MS`), also mid-turn, never while a test runs on it.
Tests: `shared/sim-line.test.ts`, `main/sim-line-flow.test.ts`.

## Pictures in replies are kept (2026-12-03)

A reply holds only a picture's path. `keepReplyImages` (files.ts) copies every picture a reply names
the moment `companion/log.ts` records it, into `<userData>/attachments/shown/` (`shown-images.ts`):
a JPEG at most 1600 px wide, with a `.src` note of its path. `files:thumbnail`, the phone's
`files.read` (`phoneFilePath`) and `conductor.image` use the copy once the file has gone (worktree
cleanup, an agent's own cleanup, /tmp); the window's pictures are made by `thumbnail.ts`, outside the main process. The size cap only removes copies whose file still exists.
Neither file nor copy: `files:thumbnail` answers `{ missing: true }` and the chat shows "Picture no
longer on disk". The brief (`SCRATCH_PROMPT`) tells agents to keep reported screenshots in
`.superagent/`. Real data: `e2e/reply-pictures-survive-real.spec.ts` (COVE_PERF_DATA, REPLY_SHOTS,
REPLY_PROJECT).

## The message box's button tooltips (2026-12-07)

"hover over this should show the hot key". `renderer/src/lib/key-tip.ts` (one listener, installed in App)
draws a tooltip for any element with `data-keytip` (name), `data-keytip-keys` (`|` between two ways)
and `data-keytip-hint`: after 500 ms, on <body> with a fixed position, above the button (below when
there is no room), kept inside the window, hidden on a press until the pointer leaves (hold to dictate
/ send). EasyChat's composer uses it for every composer (a chat, the Conductor, an opened agent):
Save for later ⌘S, Attach (no key), Dictate ⌥Space, Send ↩ (mid-turn: Send now, ⌘↩ stops and sends),
Stop ⌘. and Esc (⌘. only in the Conductor's box or an opened agent, where Esc means back). Only keys
the code binds; change the tip when a binding changes. Its `title`s are gone so the native tooltip
does not double it. Tests `lib/key-tip.test.ts`; real data `e2e/composer-keytips-real.spec.ts`
(COVE_PERF_DATA, KEYTIP_SHOTS, KEYTIP_PROJECT).

## Claude Code updates

`src/main/cli-updater.ts` (+ `shared/cli-update.ts`) runs the CLI's own
`claude update` 90 s after launch and every 12 h, unless Settings → Agents →
"Keep it up to date" is off (`cove.cliAutoUpdate` = '0', default on). The
picker's model list is the CLI's, so a new model (Fable 5.2…) reaches the user
once the CLI is new enough; the CLI's background updater had sat two weeks
behind (2.1.314 → 2.1.325). Running chats keep the version they started with.
Skipped in a test run (`COVE_USER_DATA`, `COVE_E2E_CLAUDE_BIN`).

## Chat scrolling: opens at the newest message

`EasyChat` (every chat, the Conductor's Main and docked agents included) opens at its newest message
on the first painted frame (2026-11-30: a Conductor opened 140,000 px above its end). Rules:

- Only a scroll somebody asked for unpins the bottom: wheel, touch, scroll keys, a pointer held
  down in the transcript (scrollbar, selecting text), or a jump the app makes on purpose
  (`markIntent`: Show in chat, a request scrolled into view, the ↓ button). Any other scroll while
  pinned (the whole transcript replacing the tail drawn first, rows measuring, virtualizer
  corrections) is put back at the end in `onScroll`.
- While a chat opens (mount, shown again, tail → full transcript; 1.5 s) a layout effect pins it
  before every paint and dispatches a scroll event so the virtualizer's window follows in the same
  frame; `initialOffset` makes its first window the end. A chat the person scrolled up in keeps its
  place while it stays mounted (`keptTopRef`).
- A spec that scrolls with `scrollTop = …` must send a wheel event first, like a person.
- Nothing above the view may move the text under the pointer: pictures start from their kept size
  (`lib/picture-memory.ts`), and `followRowResizes` (`lib/row-resize.ts`) corrects for a row above the view that
  changes height, also while scrolling up (the library does not).
- The place while scrolled up is a message and an offset into it (`keptRowRef`), never pixels: older history lands above.
- A streamed word reads only the open end of the transcript again (`rowReader` in EasyChat, `row-reader.test.ts`
  proves it equals reading it all). A new rule in `readRows` that looks further back belongs in that test.
- `e2e/chat-scroll-steady.spec.ts` guards all of it; `e2e/perf/scroll-perf.spec.ts` measures it on copies of real stores.
- Real-data check: `e2e/conductor-open-bottom-real.spec.ts` (COVE_PERF_DATA, BOTTOM_SHOTS): every
  frame after each open, switch and return sampled for its distance from the end.

## Our own right-click menus

The sidebar's right-click menus (project, chat, branch, file) are drawn by the app, not macOS
(`src/main/ctx-menu.ts`, `components/ContextMenu.tsx`). Main still builds the same
`MenuItemConstructorOptions` template with its `click` handlers and calls `popupMenu(win, template)`;
the window gets a plain description (`ctxmenu:show`), draws it at the right-click point (taken from
the window's own `contextmenu` event, not the screen pointer), and the pick comes back as an id
(`ctxmenu:pick`) that runs the item's own `click`. Arrows, Return and Esc work; a click away closes it;
it holds native views (browser pane) back with the overlay lock. The browser pane's page menus
(`browser.ts`) stay native: a native view sits above all HTML, so a drawn menu could not show there.
e2e: `context-menu.spec.ts`.

## Checks

`npm run typecheck`, `npm test` (vitest), `npm run lint`, and
`npx playwright test` for e2e — from `app/`.

The e2e suite runs quietly (no windows, headless Brave) and should be all
green. **Never launch an app build from /tmp or from a folder without its
node_modules** (an old build for a before/after run is built inside `app/`,
e.g. `electron-vite build --outDir out-before`): it cannot find better-sqlite3.
`src/main/boot.ts` is main's first code (out/main/index.js; the app is
out/main/app.js): in an agent run (`SUPERAGENT_AGENT_RUN=1`, set in every
agent's shell) or a test run (COVE_USER_DATA / COVE_PERF_DATA / COVE_E2E_*) it
sends `dialog.showErrorBox`, uncaught exceptions and a failed load to stderr
with exit 1 instead of a native dialog (`boot.test.ts` launches a build missing
better-sqlite3). Never import anything heavy into boot.ts. `COVE_E2E_PROJECT` seeds a project with no conversation, unlike adding
one in the app, so a spec that needs the composer creates a chat first (see
smoke.spec.ts). Opt-in live specs spend tokens: `CLAUDE_LIVE=1` for
loop-live, `CODEX_LIVE=1` for codex-live.

The companion e2e suite needs the relay repo beside this one. Without it the
suite skips itself, which is why CI stays green.

- **Nothing closes an agent that still holds work of its own** (2026-12-09, "why would unsaved work be closed?", a repeat of 2026-12-06). Facts on a data_copy: #194 #195 #199 were auto-closed on 2.1.4-beta.2, which was built BEFORE the Dec 6 gate (`869ba33f` shipped in beta.3, not yet installed: check the installed version first); #167 was closed by Main's own `conductor_close_session how:'keep'` (the gate only asked for a `how`). "kept: unsaved work" on a Closed card only ever meant the clean-up kept the FOLDER; it now reads "folder kept: …". Now (`closeIfSafe` runs `settleForClose(…, {strict: true})`): edits not saved anywhere, a new non-junk file, a settings file that differs from the project's, or commits not on main (recorded base) in ANY repo of its folder = verdict `keep` (`kept: 'unsaved' | 'unmerged'`), nothing written, the agent stays open with the card's Not finished mark "Not finished: unsaved work (<repo, count>)" (`markNotFinished`; `releaseNotFinished` in the 30 s sweep once a later look is clean). What the copy only inherited from the project's own checkout (same content) is not the agent's (`ownWork`). Main's close tool refuses `how: keep|discard` on such an agent unless the person's LATEST message asks to close (`personsGo`, with `unsaved_ok`) and hands Main an ask block ("Close anyway"); the card's Close click asks natively first (`heldWork` + `setConfirmCloseProbe`, a No keeps it open as Not finished); the phone's Close is refused with "close it on the Mac". Tests: `main/close-paths*.test.ts` (every path, dirty + unmerged), `close-guard-core.test.ts` (strict). Real data: `e2e/conductor-closed-countdown-real.spec.ts` (shots in `.superagent/closed-unsaved/`).
- **Closed has no "kept" state** (2026-12-09, "the one in closed should all be automatically deleted! no 'kept' state is allowed"). `judgeWorktree(f, closed)`: a closed agent is always due at its countdown, pinned or "Keep" included (`candidates`); work its folder still holds (edits, ignored data files, commits not on main) goes to a rescue branch / `.superagent/from-agents/…-unsaved` first (`Deps.rescue` = `settleForClose` non-strict, write) and then folder and agent go; a folder that is not its own copy (project folder, link, outside `.worktrees`, shared with a staying chat) only loses the record; a process in the folder, a failed save or an unreadable folder just waits for the next run, never shown. `cardInfo` returns only `removesInDays` / `deletesAt` for a closed agent (never `keptReason`), `cleanupView.keptNotice` is empty, the bulk delete dialog has no tick for closed agents (open ones keep it). Anything that holds work is never closed in the first place (the 2026-12-09 close guard above). The iPhone had no kept wording. Tests: `main/conductor-cleanup-core.test.ts`, `conductor-bulk-delete-core.test.ts`, `conductor-cleanup.test.ts`, `e2e/conductor-cleanup.spec.ts`, real data `e2e/conductor-closed-countdown-real.spec.ts` (no meta matches /kept/).

## The Conductor knows what is not released yet (2026-12-09)

"Conductor should have overview on stuff like this: one is not released yet, do you want to release etc." `shared/release-overview.ts` (words, `unreleasedBlock`) and `main/release-overview.ts` (git, cached 5 min, refreshed in the background): per repository of the project, the commits on main after its last release: the newest version tag on main (desktop style) or the newest "build N for TestFlight / App Store" commit (iOS); bookkeeping (version bumps, `[skip ci]`, merges) left out; a repo with neither marker is not reported. `buildStateBlock` puts it in Main's state block as NOT RELEASED YET, whole when new or changed, else one "unchanged" line; the prompt rule "Not released yet" tells Main to raise it once per set as an ask block (Release a beta / Not yet) and never release without the person's yes. Tests: `shared/release-overview.test.ts`, `main/release-overview.test.ts` (real temp repos). Not built yet: a card in the Conductor view and the phone.

## Chrome for Testing

Any Playwright/Puppeteer Chromium launch (scripts, e2e) passes `--use-mock-keychain` and `--password-store=basic`, or macOS asks for "Chromium Safe Storage" in the login keychain. Agents are told this in `app/src/main/prompts.ts`.

## Naming: it is "Superagent Control" (2026-12-17)

Skydive became "the Dot" ("lets not call it skydive anymore"), then "dot is used by openai already" and the person picked **Superagent Control**. Computer use, the live screen stream and the menu-bar icon are one feature with that name, in UI text (Settings group "Superagent Control", switch "Let Superagent Control use this Mac", What's new "Superagent Control: in your menu bar"), prompts, tool descriptions, docs and future notes. Past release notes (`app/notes-2.1.22-beta.1.md`, `notes-2.1.23-beta.1.md`) keep the old name; internal identifiers (`dot.ts`, `dot.*` keys, `#dot` hashes) and verbatim quotes stay. It stays beta-only: stable builds must not show it.

## Where the rest of the notes are

Most notes live in `docs/agent-notes/`, one file per topic, moved there word for word to keep this file short: Claude Code sends this file with every request an agent makes, so every line here is paid for again and again. Before you change a file, look up its notes: `rg -l '<file name>' docs/agent-notes` (or the index below) and read what it finds. When you add notes, put them in the topic's file (or a new one) and add or update its one line below; keep this file to the working rules everyone needs at once.

- **The landing hero** → `docs/agent-notes/landing-hero.md` (2 KB). The carousel at the top of superagent.computer: its five stories, how to retake it, and where its photos come from. Files: docs/hero-live.js, docs/hero-app.js, docs/hero-more.js, scripts/landing-hero-*.mjs, scripts/check-landing-hero.mjs.
- **The desk's tabs and a pane beside** → `docs/agent-notes/desk-tabs-and-beside.md` (2 KB). Files / Todo / Terminal / Browser switch like tabs; ⌥-click or right-click → Open beside puts a second pane next to the tab. Files: lib/desk-tabs.ts, ChatDesk.tsx, lib/local-menu.ts, ContextMenu.tsx, e2e/desk-beside.spec.ts, e2e/desk-tabs-real.spec.ts.
- **The Terminal pane** → `docs/agent-notes/the-terminal-pane.md` (3 KB). The person's OWN shell beside the chat, like the board: desk toolbar button "Terminal", View → Toggle Terminal (⌃), ⌘K "Toggle terminal". Files: components/TerminalPane.tsx, terminal.css, lib/terminal-theme.ts, main/terminal-core.ts, main/terminal.ts, shared/terminal.ts.
- **The row under the message box** → `docs/agent-notes/composer-settings-row.md` (2 KB). Agent, model, one settings button (Mode, Until done, Routing, Answers, Browser) that names the mode and what is not at its default, the meter; one line. Files: ChatSettings.tsx, chat-settings.css, hooks/useChatSettings.ts, lib/chat-settings.ts, e2e/chat-settings-real.spec.ts.
- **Auto-allow and the injection check** → `docs/agent-notes/auto-allow-and-the-injection-check.md` (1 KB). Auto-allow (per Conductor) answers the agents' permission prompts (shared/auto-allow.ts). Files: shared/auto-allow.ts, guardrail.ts, shared/injection-risk.ts, shared/injection-risk.test.ts, main/real-path.test.ts, e2e/held-real.spec.ts.
- **The Builds tab** → `docs/agent-notes/builds.md` (5 KB). What is out, what waits, a running or failed release, each build's status at Apple (App Store Connect key); only in a project that ships (`buildsShown`). Files: shared/builds.ts, main/builds.ts, BuildsPanel.tsx, main/testflight-builds.ts, shared/apple-builds.ts, main/app-store-connect.ts, main/apple-key.ts, main/own-key-vault.ts, AppleConnect.tsx, e2e/builds-real.spec.ts, e2e/builds-status-real.spec.ts.
- **Every feature has a tool** → `docs/agent-notes/every-feature-has-a-tool.md` (3 KB). Audit and gap list: .superagent/tool-coverage/GAPS.md. Files: chat-actions.ts, .superagent/tool-coverage/GAPS.md, main/app-tools-more.ts, main/app-tools-manage.ts, e2e/app-tools-more-real.spec.ts, e2e/app-tools.spec.ts.
- **The dot** → `docs/agent-notes/the-dot.md` (2 KB). src/main/dot.ts is a second window: a frameless, transparent, always-on-top panel with a tile in its corner, loaded from the same page with #dot… Files: src/main/dot.ts, e2e/dot.spec.ts, e2e/dot-live.spec.ts, main/tray.ts, tray-glyph.ts, shared/dot-bar.ts.
- **Dictate anywhere** → `docs/agent-notes/dictate-anywhere.md` (3 KB). Press ⌃⌥ D in any app, speak, press again: the words are shaped for the place (email, chat, code, terminal, notes, document, search, web form) and typed into… Files: .superagent/dictation-everywhere/DESIGN.md, shared/dictation-context.ts, main/dictate-anywhere-core.ts, main/dictate-anywhere.ts, native/focusctx.swift, e2e/dictate-anywhere-settings-real.spec.ts.
- **Apple's models for the fast jobs** → `docs/agent-notes/apple-s-models-for-the-fast.md` (3 KB). native/fm.swift (Foundation Models over stdio, built by native/build.sh, shipped as fm) and main/apple-model.ts (main only; rules in shared/apple-model.ts). Files: native/fm.swift, native/build.sh, main/apple-model.ts, shared/apple-model.ts, shared/apple-model.test.ts, main/apple-model-helper.test.ts.
- **The browser, like a browser** → `docs/agent-notes/browser-like-a-browser.md` (5 KB). What a site may use is asked of the person, links open tabs, find, downloads, history and bookmarks, the page menu, full screen, clearing a site, Return in the agent's browser; what an agent or a page must not get from each. Files: main/site-permissions.ts, main/page-downloads.ts, shared/site-permissions.ts, shared/page-downloads.ts, BrowserBars.tsx, BrowserTabs.tsx, main/browser.ts, main/typed-login.ts, shared/bare-address.ts, main/pane-caller.ts, main/popup-window.ts, main/tab-openers.ts, shared/chat-tabs.ts, main/chat-browser-tabs.ts, shared/site-address.ts, lib/find-words.ts, shared/page-zoom.ts, main/pdf-zoom.ts, e2e/browser-parity.spec.ts, e2e/browser-closed-tab.spec.ts, e2e/browser-zoom.spec.ts, e2e/browser-guards.spec.ts, shared/browser-library.ts, main/browser-library.ts, BrowserLibrary.tsx, BookmarkStar.tsx, NewTabPage.tsx, lib/browser-library.ts, e2e/browser-library.spec.ts.
- **Browser first** → `docs/agent-notes/browser-first.md` (2 KB). The page fills the desk and the chat floats over it, in the bottom-right corner (src/main/float-chat.ts, src/renderer/src/float/FloatChat.tsx,… Files: src/main/float-chat.ts, src/renderer/src/float/FloatChat.tsx, src/shared/float-chat.ts, overlay-stack.ts, browser-first.spec.ts, scripts/_compose-layers.py.
- **Links and the agents' browser** → `docs/agent-notes/links-and-the-agents-browser.md` (3 KB). The person: "default should be superagent browser", for agents and for links they click. Files: shared/link-open.ts, renderer/src/lib/link-clicks.ts, main/links.ts, e2e/browser-switch-real.spec.ts, shared/kv-owned.ts, link-open.spec.ts.
- **Uploading files in the browser** → `docs/agent-notes/browser-uploads.md` (4 KB). `browser_upload_file` on every kind of upload; the file window a press asks for is held, never shown. The approval card is written from the page and binds the upload. Files: main/file-chooser.ts, main/upload-approval.ts, automation.ts, page-scripts.ts, e2e/upload-file.spec.ts.
- **Computer use** → `docs/agent-notes/computer-use.md` (10 KB). src/main/computer-use.ts (permissions, screenshots, consent, ⌥Esc), src/main/computer-tools.ts (the agent's computer_* tools) and native/cuse.c (the helper… Files: computer-use.test.ts, src/main/computer-use.ts, src/main/computer-tools.ts, native/cuse.c, native/build.sh, cuse-helper.test.ts.
- **Saved logins** → `docs/agent-notes/saved-logins.md` (6 KB). Settings → Logins and the agent's logins_list / sign_in tools (main/logins.ts tools, IPC and the "Save this login?" offer; main/login-vault.ts the store;… Files: main/logins.ts, main/login-vault.ts, main/login-fill.ts, shared/logins.ts, main/totp.ts, peer-pid.ts.
- **Keys agents use and never see** → `docs/agent-notes/keys.md` (5 KB). The box a person pastes a key in (ask_for_key), and run_with_key, which hands it to a command the person allows each time and tries to hide it in the output. Files: shared/keys.ts, main/keys.ts, main/key-programs.ts, main/key-vault.ts, main/key-files.ts, main/key-run.ts, main/key-hide.ts, KeyCard.tsx, e2e/keys-real.spec.ts, e2e/decisions-real.spec.ts.
- **Remote control** → `docs/agent-notes/remote-control.md` (14 KB). src/main/remote-control/ (control.ts the rules, input.ts validation, stream.ts frames, banner.ts the Mac's own windows, index.ts the wiring),… Files: control.ts, input.ts, stream.ts, banner.ts, index.ts, src/shared/remote-control.ts.
- **The mini browser of an opened agent** → `docs/agent-notes/the-mini-browser-of-an-opened.md` (7 KB). "maybe we can also show mini browser version floating when agent is browsing?" An agent opened in the Conductor never shows its page (the docked chat has no… Files: dock-big.css, e2e/mini-browser-real.spec.ts, components/MiniBrowser.tsx, mini-browser.css, shared/mini-browser.ts, scripts/_compose-layers.py.
- **A project's name and icon** → `docs/agent-notes/a-project-s-name-and-icon.md` (3 KB). A Conductor told the person it had "no tool" to rename a project or change its badge. Files: main/project-look.ts, shared/project-look.ts, main/project-look-ipc.ts, shared/kv-owned.ts, ProjectLookSheet.tsx, project-look.css.
- **Phone pushes** → `docs/agent-notes/phone-pushes.md` (2 KB). Only a question for the person or what the agent sends with notify_person, one push per project, replacing the last; a single question's options are buttons on the push. Files: shared/push-digest.ts, main/push-intent.ts, main/companion/push-digest.ts, companion/push.ts, companion/index.ts, push-replay-real.test.ts.
- **The phone link** → `docs/agent-notes/the-phone-link.md` (11 KB). src/main/companion/ (relay client and its pacer, one ClientConn per phone, log.ts events; the same-Wi-Fi link; the Mac's settings from the phone), iOS Connection.swift. Files: log.ts, mac-settings.ts, notify-prefs.ts, relay-pacer.ts, direct-server.ts, direct-crypto.ts, DirectTransport.swift, Connection.swift, companion/e2e.test.ts, devices.test.ts, e2e/phone-relink-real.spec.ts.
- **A phone's queued messages** → `docs/agent-notes/phone-queue.md` (1 KB). When they go out while agents are swapped, and when a row is deleted. Files: main/phone-queue.ts, main/agent.ts, companion/rpc.ts, e2e/phone-queue-switch.spec.ts.
- **Accounts and connectors** → `docs/agent-notes/accounts-and-connectors.md` (8 KB). src/main/accounts.ts (accounts, the default per agent, the pick rule), src/main/connectors.ts (claude.ai connectors), src/main/agent-signin.ts (every sign-in,… Files: src/main/accounts.ts, src/main/connectors.ts, src/main/agent-signin.ts, .credentials.json, shared/account-limits.ts, accounts.ts.
- **Token savings without a quality cost** → `docs/agent-notes/token-savings-without-a-quality-cost.md` (6 KB). The audit is .superagent/token-audit/REPORT.md (section 3); the measurements are in .superagent/token-savings/. Files: .superagent/token-audit/REPORT.md, shared/model-fallback.ts, agent.ts, shared/conductor-watch.ts, conductor-watches.ts, shared/supervision.ts.
- **Auto in the Model menu** → `docs/agent-notes/auto-model.md` (3 KB). The model by how hard the task is: opt-in, Claude only, picked once per chat or agent, only ever moved up. Files: shared/auto-model.ts, main/auto-model.ts, claude/models.ts, main/agent-auto-model.test.ts, e2e/auto-model-real.spec.ts.
- **Conductor** → `docs/agent-notes/conductor/README.md` (155 KB) the basics and an index of 65 topic files. A project can have one Main chat that starts, routes to and closes worker sessions (src/main/conductor-store.ts rows, conductor-tools.ts tools and IPC,… Files: shared/conductor-state.ts, ConductorCardAsk.tsx, conductor-state.test.ts, shared/ask-link.test.ts, fixtures/agent-states-agree.json, shared/agent-wait.test.ts.
- **First run** → `docs/agent-notes/first-run.md` (2 KB). Start surface (components/StartScreen.tsx + start-screen.css): shown whenever no project is on screen (a new person, or none open; App renders it beside the… Files: components/StartScreen.tsx, start-screen.css, lib/start-surface.ts, OnboardingConductor.tsx, start-screen.spec.ts, onboarding-choices.spec.ts.
- **Dictation** → `docs/agent-notes/dictation.md` (4 KB). Hold ⌥Space or the composer's mic (tap = hands-free), speak, let go. Files: native/dictate.swift, native/build.sh, main/dictation.ts, shared/dictation-frames.ts, asr.worker.ts, shared/dictation-cleanup.ts.
- **Who has the keyboard** → `docs/agent-notes/keyboard-owner.md` (2 KB). It stays where the person last clicked or typed; never call `webContents.focus()` in main, use giveKeyboard / restoreKeyboard. Files: main/keyboard-owner.ts, main/pane-key-guard.ts, lib/composer-autofocus.ts, e2e/pane-key-guard.spec.ts, e2e/keyboard-owner-real.spec.ts.
- **Settings: rows, icons, search** → `docs/agent-notes/settings-search.md` (2 KB). Every setting is one entry (title, words, icon, page) that its row and the search both read; a new row needs an entry. Files: lib/settings-index.ts, lib/settings-search.ts, lib/setting-landing.ts, SettingRow.tsx, SettingsResults.tsx, setting-row.css, e2e/settings-search.spec.ts.
- **Keyboard shortcuts** → `docs/agent-notes/keyboard-shortcuts.md` (2 KB). The whole set is shared/shortcut-sheet.ts (what the cheat sheet draws: ⌘/, ?, Help → Keyboard Shortcuts, Settings → Keyboard "Show all shortcuts", the… Files: shared/shortcut-sheet.ts, shared/shortcuts.ts, main/menu.ts, lib/app-shortcuts.ts, lib/keyboard.ts, keyboard.css.
- **Agents start freely** → `docs/agent-notes/agents-start-freely.md` (2 KB). The fixed cap of 4 working agents (ACTIVE_MAX) is gone: the Conductor's receipt "Queued: 4 agents are already working" held a ticket on a Mac at load 4 of 18… Files: shared/load-policy.ts, main/conductor-load.ts, shared/load-policy.test.ts, main/conductor-load.test.ts, shared/heavy-jobs.test.ts.
- **Favorites in the sidebar** → `docs/agent-notes/favorites-in-the-sidebar.md` (2 KB). A section under Pinned, above Chats (FavoritesSection in Sidebar.tsx, reusing PinnedRow with sortable={false}; assets/favorites.css). Files: assets/favorites.css, shared/favorites.ts, main/favorites.ts, main/favorites-schedule.ts, main/favorites.test.ts, e2e/favorites-real.spec.ts.
- **Performance notes** → `docs/agent-notes/performance-notes.md` (10 KB). Never run git (or any child process) synchronously on the main thread in a path a window polls: session-git.ts reads a Conductor session's branch / unmerged /… Files: session-git.ts, session-git-base.test.ts, e2e/perf/budget-perf.spec.ts, .superagent/keep/perf-report.md, e2e/perf/stream-perf.spec.ts, coalesce.ts.
- **Switching Conductors stays fast** → `docs/agent-notes/switching-conductors-stays-fast.md` (4 KB). Warm the others, freeze the hidden (lib/prewarm.ts, lib/use-live-store.ts); native views hide in layout effects, before main is asked anything. Files: lib/after-paint.ts, e2e/conductor-switch-ghost.spec.ts, lib/prewarm.ts, lib/use-live-store.ts, e2e/conductor-switch-theme-real.spec.ts, shared/idle-sweep.ts, idle-sweep.test.ts, main/agent-reclaim.ts.
- **Memory** → `docs/agent-notes/memory.md` (4 KB). "why are we using a lot of ram?" (Activity Monitor: renderers 2.5 + 2.2 GB, GPU 985 MB). Files: e2e/perf/memory-perf.spec.ts, scripts/heap-retainers.py, shared/pane-sleep.ts, pane-sleep.spec.ts, shared/mount-keep.ts, e2e/revisit-theme-real.spec.ts.
- **The dot's voice session** → `docs/agent-notes/the-dot-s-voice-session.md` (2 KB). "Talk" beside the dot's mic: a session that keeps the on-device dictation engine listening one segment at a time (renderer/src/dot/Dot.tsx, rules in… Files: renderer/src/dot/Dot.tsx, shared/voice-session.ts, shared/voice-session.test.ts, e2e/dot-voice.spec.ts, .superagent/computer-speed/REPORT.md, computer-bench.test.ts.
- **Finish check, judged tests, review limits** → `docs/agent-notes/finish-check-and-judged-tests.md` (3 KB). A Stop hook in every Claude agent's --settings sends a DONE back (exit 2) when a judged test changed or scripts/check.sh fails, 3 tries; judged_tests refused in PreToolUse; reviewers capped at 5 nits with file:line. Files: shared/finish-check.ts, main/finish-check.ts, shared/judged-tests.ts, main/judged-tests.ts, shared/conductor-review.ts, main/finish-check-live.test.ts.
- **Interrupts of our own** → `docs/agent-notes/interrupts.md`. One conversation, one process: a run we cut says nothing more, is never retried, and what is sent meanwhile, or was never answered, goes to the next run once, in the order sent. A Conductor's step moves to the background instead of being cut, and a question never ends work already there. An order to an agent is never cut, doubled or shown as a refusal. A question typed mid-work is answered first, and an answer sent as thinking is shown as words (only an answer: other narration stays grey). A Conductor also answers beside its running turn (quick reply), and the chat always says what goes on, from main (`agent:phase`), never a window's guess. A Conductor's state block says only what changed, and it compacts while the person is quiet (`shared/tidy.ts`). Files: shared/state-changes.ts, shared/tidy.ts, main/quick-reply.ts, shared/turn-phase.ts, main/model-recovery.ts, main/agent.ts, main/unanswered.ts, main/owed-answer.ts, shared/queued-interrupt.ts, main/agent-interrupt.test.ts, e2e/interrupt-one-process.spec.ts.
- **The workspace switcher** → `docs/agent-notes/workspace-switcher.md` (2 KB). Top left of the sidebar like a profile; compact icon beside the show-sidebar arrow when hidden. Files: components/WorkspaceSwitcher.tsx, workspace-switcher.css, App.tsx, main.css, e2e/workspace-profile-real.spec.ts.
- **The top of the sidebar** → `docs/agent-notes/sidebar-top.md` (4 KB). Today, Routines and Apps as buttons, the Recents / Conductor headings; the needs badge wraps, never runs under the plus. Files: sidebar-top.css, Sidebar.tsx, AppsRow.tsx, e2e/sidebar-top-real.spec.ts.
- **Incognito chats** → `docs/agent-notes/incognito-chats.md` (2 KB). Nothing of one stays after delete, quit or a crash, nothing of an ordinary chat goes with it; ask incognito-ids.ts before writing anything down about a chat. Files: main/incognito-ids.ts, main/incognito.ts, main/store.ts, lib/incognito-storage.ts, e2e/incognito-traces.spec.ts.
- **Sent while the chat loads** → `docs/agent-notes/sent-while-loading.md` (2 KB). A load merges into what the window already made, never replaces it; a message lost that way is put back once. Files: shared/lost-sends.ts, EasyChat.tsx, main/store.ts, e2e/sent-while-loading.spec.ts.
- **Cleaning up the Mac** → `docs/agent-notes/cleaning-up-the-mac.md` (7 KB). Grown simulators, forgotten emulators, other apps' caches, and the clean-up agent (Automatic / Ask me first / Off), limited in code. Files: shared/sim-trim.ts, shared/big-procs.ts, main/big-caches.ts, main/disk-biggest.ts, main/cleanup-agent.ts, cleanup-agent-core.ts, CleanupCard.tsx.
- **Leftover simulator apps** → `docs/agent-notes/simulator-leftover-apps.md` (4 KB). Which apps go by themselves from the shared simulators, when, and whose stay; only devices Superagent made. Files: main/sim-app-cleanup-core.ts, main/sim-created.ts, main/sim-handoff.ts, main/sim-guard.ts, shared/sim-commands.ts.
- **Light simulators** → `docs/agent-notes/light-simulators.md` (3 KB). What a boot costs, the wallpaper gallery switched off before each boot, log streams nobody reads. Files: shared/sim-light.ts, main/sim-light.ts, main/sim-gate.ts, main/agent-reclaim.ts.
- **Apps people make in Superagent** → `docs/agent-notes/user-apps.md` (16 KB). One Agents row opens the page, the agent store (own ones, ready ones, create, add from a file); people read "agent", the code says app; an agent builds a small page beside its chat, run in a locked view with its own data and Undo; helpers let a made app read one folder (macOS fence) or ask to run a command; own agents also open on iPhone and iPad. Files: main/user-app-mac.ts, main/app-fence.ts, main/user-app-view.ts, main/user-app-lock.ts, main/user-app-files.ts, main/user-apps.ts, main/user-apps-tools.ts, preload/user-app.ts, companion/apps-rpc.ts, lib/user-apps.ts, AppsPage.tsx, AppPane.tsx, e2e/user-apps.spec.ts.
- **Ready apps start by themselves** → `docs/agent-notes/app-start.md` (9 KB). The contract; read before building a ready app: its five states, what it declares, steps of its own, how its agent reports, asks and saves. Files: shared/app-catalog.ts, shared/app-job.ts, main/user-app-start.ts, main/user-app-steps.ts, shared/months.ts, AppStart.tsx, main/catalog/, e2e/app-start.spec.ts.
- **Get my invoices** → `docs/agent-notes/invoices.md` (8 KB). The ready agent that collects a month's invoices: main reads and files, the agent only steers; what it may press; downloads for our own pages. Files: main/invoices.ts, main/invoices-job.ts, main/invoices-guard.ts, main/invoice-sheet.ts, shared/invoices.ts, shared/invoice-facts.ts, shared/invoice-kind.ts, shared/invoice-mails.ts, e2e/invoices.spec.ts, main/own-page.ts.
- **Inbox, the ready app Superagent draws itself** → `docs/agent-notes/inbox.md` (2 KB). Mail is read by an agent started without tools, never by the app's chat; code checks what it says; sending asks each time. Files: main/inbox/, shared/inbox-read.ts, shared/inbox.ts, components/inbox/InboxView.tsx, e2e/inbox.spec.ts.
- **Meetings** → `docs/agent-notes/meetings.md` (5 KB). Record, words on this Mac, minutes by an agent without tools; drawn by the window itself; starts only on a person's click. Files: shared/meetings.ts, shared/meeting-minutes.ts, main/meetings/engine.ts, main/meetings/agent.ts, lib/meetings.ts, MeetingsView.tsx, native/callsound.swift.
- **The prompt library** → `docs/agent-notes/prompt-library.md` (2 KB). ⌘P: prompts kept to use again in every project; inserted, never sent; [blanks] with Tab. Files: shared/prompt-library.ts, main/prompt-library.ts, PromptLibrary.tsx, lib/prompt-insert.ts, e2e/prompt-library.spec.ts.
- **What agents are told** → `docs/agent-notes/agent-instructions.md` (2 KB). The standing prompts: one rule per subject, a size limit, what is said once and where. Files: main/prompts.ts, shared/headless.ts, main/screen-guard.ts, shared/conductor.ts, main/conductor-tools.ts, shared/agent-status.ts, shared/conductor-prompt-size.test.ts.
- **Tests and CI** → `docs/agent-notes/tests-and-ci.md` (2 KB). What runs where, real git in tests, waits, the Windows known-failures list, why a test copy is never in the Dock. Files: test/git-fast.ts, test/quiet-electron.ts, e2e/quiet-dock.spec.ts, vitest.config.ts, scripts/ci-new-failures.mjs, test/close-paths-project.ts, .github/workflows/windows.yml.
- **Which shell commands give a chat its own worktree** → `docs/agent-notes/shell-writes.md` (2 KB). The gate before a shell command, copies that keep links, untouched worktrees back to links. Files: main/shell-writes.ts, main/shell-lex.ts, main/copy-on-write.ts, main/copy-shrink.ts, main/chat-copy.ts.
- **Ship check** → `docs/agent-notes/ship-check.md` (4 KB). The ready app that opens a project like a new user and gives a verdict: only what goes wrong twice counts, the best it says is "No problems found" with what it opened and what it cannot see, and what its conversation may never do. Files: shared/ship-check.ts, shared/ship-limits.ts, main/ship-check.ts, main/ship-session.ts, main/ship-owner.ts, main/ship-start.ts, main/ship-shell.ts, main/ship-look.ts, main/ship-ledger.ts, main/ship-result.ts, main/ship-facts-app.ts, main/ship-guard.ts, catalog/ship-check.html, codex/session.ts, e2e/ship-check.spec.ts.
- **The file viewer's code editor** → `docs/agent-notes/code-editor.md` (1 KB). CodeMirror for View and Edit: languages, big files, wrap, agent changes, keys that must not reach the desk. Files: FileViewer.tsx, CodeView.tsx, code-view.css, lib/code-language.ts, lib/code-document.ts, lib/code-setup.ts, lib/typing.ts.
