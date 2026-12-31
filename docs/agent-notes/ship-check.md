# Ship check (2026-12-30)

"Does my app really work before I release it?" One press on a project opens it like a new user would, and ends with a
verdict. A ready app (docs/agent-notes/app-start.md); this is what it has of its own.

**The path.** Tile (`tiles: 'release'`, one true line from git) → `beginShipCheck` puts the check in the app at once and
tells the agent its id → `ship_look` opens the screens without a model → the agent goes through the main paths →
`skipped` and `ended` → the page gives the verdict → "Fix this" or the release notes.

## Rules that keep it honest

- **The verdict is worked out from what Superagent saw, never from what the agent reports** (third review, 2026-12-31).
  `verdictOf` in `catalog/ship-check.html` reads the entries; main writes them from its own ledger (`main/ship-ledger.ts`).
  The agent's words can only take away from it. "Ready" is said of web apps alone and needs: ended, `looked`, `whole` (main
  watched from the first page to the last; absent after a restart, and then the page says it cannot tell), no error, nothing
  left. A problem to fix counts from `seen` 2; once is "went wrong once", never "Ready". iPhone, Mac and unknown apps:
  "No problem in what the agent opened".
- **Any error it saw** (`answerFault`, `consoleFault`): an own answer of 500 and up, a script or style that does not load, an
  uncaught script error, a press that leads to an error page or an empty one: a problem, on every visit, also after the agent's
  presses and until 1.5 s after the last. What may be meant (a 4xx of data, `console.error`, an error after the check held
  something back) stands under "Not checked", because it cannot be told. Missing pictures stay a small thing.
- **Anything it found and nobody tried** (`seePage`, before and after every tool): links, buttons, `[onclick]`, roles, a hand
  as pointer, elements that listen for a press (the browser's own list, `heardIn`), fields, forms without a button; also hidden
  ones, in frames of the same site and open shadow roots. Kept by page AND words AND which of them; after a press that brings
  up other headings or fields, a button with the same words is another one. Not to be read (closed shadow roots, frames from
  elsewhere, a page-wide canvas): named. A press answered Cancel was not tried. `ship_look` tells the agent what is left.
- **"Ready, apart from: Log out"** (amber, in the headline): entries of `skipped` with `aside`, which main alone may set, from
  a closed list: `LOG_OUT` and files whose address answers a HEAD without an error (`ship-look.ts`). Nothing else gets in.
- **The first round reports only what happened twice** (`main/ship-look.ts`): an error status, an empty page, missing
  pictures, a page wider than the window, something behind it that failed, a script error. It waits until the
  text of a page has settled: a picture taken too early looks like a bug.
- It has a browser pane of its own (`shipPane`, in memory, new for every check, 1280 × 800): a visitor nobody knows, not the tab the person is in.

## What a check may not do, and where that is held (security review, 2026-12-31)

Words on a button and a prompt are no limit. Rules, pure: `shared/ship-limits.ts`. What a check is about, main's own
knowledge and never the page's or the agent's: `main/ship-state.ts` (kv `shipCheck.<chat>`).

- **The network** (`main/ship-session.ts`, `shipRequest`): every request of the check's session is judged before it leaves,
  also from workers, frames, beacons and redirects. Anything but GET/HEAD/OPTIONS goes to the checked origin alone, and only
  after the person's one yes per check (`askOnce`, card `ship_send`); a live app gets none. A socket to the app asks the same
  way, but for Next's reload address and Vite's (its token must stand in the server's own `@vite/client`), and those only when
  the project's start command runs Next or Vite (`dev`) and the program is known to be the project's. Reads: other programs on this Mac only when they belong to the project, home-network devices never.
- **How long a yes lasts**: until `ended` is handed in, Stop, the end of the turn, or another address (`endYes`,
  `dropAddress`). The simulator is a question of its own (`simYes`).
- **Whose address it is** (`main/ship-owner.ts`): the program that listens there, or one above it, was started in the project's
  folder (lsof, ps), and not in a worktree below it. Another program: not opened. Looked at anew before everything that is
  sent, and again after the card was answered: the port may have changed hands meanwhile. Not to be told (a container, Windows): the card names the address. Asked
  again before a question and at each tool. An address the person pasted is taken as meant.
- **The words** (`pressed` in `main/ship-check.ts`) are the second layer: read in an isolated world, through frames and open
  shadow roots, with where the form leads. What cannot be read is not pressed, and what was read is what is pressed.
- **The first round** leaves links alone that act by address or name, and names them. Of a live app: the given page and plain
  links in its main navigation. A page has 20 s, four slow ones end the round.
- **Frames and workers with a process of their own** get the page's script too (`firstInEveryPage(…, true)`, auto-attach).
- **The start command** (`main/ship-start.ts`): every script it calls is read. Closed lists of what is plain (`PLAIN`,
  `CALLS_PLAIN`); any other word before the app's file, another package (`--prefix`, `-w`, `-r`, `--filter`) or a hook asks, and
  the person is told what. Would deploy or delete: not offered.
- **Claude only** (`AppAgent.only`, `onlyClaude`): Codex in its open mode runs commands past our hooks. Forced in `startAgent`,
  `createUserApp`, `chatOf`, the phone and the picker; without Claude the first screen says so, with "Connect Claude".
- **The agent's tools** are a short list: `shipAgentVerdict`, `main/ship-guard.ts`, `main/ship-shell.ts`. Goes: reading git in
  the project and the exact start command. Refused: what is known to change or send, and files with keys. Everything else asks
  the person. Claude gets `--tools` and `--strict-mcp-config`, and `everyToolHook` sends every other tool through the hook.
- **Measured entries** (`c-xxxxxxxx-s/m/x…`, `looked`) are written by main alone (`handInRefusal`); without `looked` a web app is
  never "Ready".
- **Stop** and the end of the turn close the pane (`endShipRound`), crash-proof against a script that never ends.
- No windows, downloads, other apps, permissions, devices or dialogs (`guardPage`). `browser.ts` has `setOwnPane` for this only.

**What it does not hold.** A click handled for a whole list by the box around it, when nothing in it looks pressable. The moment between looking at a port and the request reaching it. Another program that nobody can tell apart is read from and named (`mayHaveRead`), also behind an internet name that leads to this Mac. A GET of the app itself that changes something under an unknown name. What the app does after the
person's yes. What its start script does. Reads of an app that was started from the home folder or in a container, from other programs. A GET to a
server on the internet, also one whose name leads into the home network. Service workers were not tried for WebTransport. Keys written into ordinary code. In the simulator nothing
can be read or held back, so pressing there needs the person's yes.

## "Fix this"

A page can start nothing, so it takes two presses: "Choose to fix" on the card sets `picked`, the button above starts
`fixShipProblem`: an ordinary conversation in the project, on its own branch, with that project's agent and permissions. The
page keeps `tofix` for it, the worst last because the last stands first above. "Check it again" tells the agent the open
problems of the last check; one seen fixed gets `gone`, `goneIn` and an `after` picture.

## Added to the shared piece for it

`start.tiles: 'release'`, `start.open.apart` (the button starts a conversation elsewhere), `StartDeps.begin` / `apart`, and the
page's `next` key (which button stands out). Any app may use them.

## Tests

`e2e/ship-check.spec.ts` (the café in `_ship-samples.ts`, with planted bugs, without, and small enough to be "Ready"; `SHIP_SHOTS`
takes pictures), `e2e/ship-check-hostile.spec.ts` (made-up sites that mean harm: what the server received counts),
`e2e/ship-check-again.spec.ts` (the second review: sockets, a wrong "Ready", whose yes, only Codex; helpers in `_ship-bad.ts`),
`e2e/ship-check-verdict.spec.ts` (the third review: a table of made-up apps with an agent that reports nothing, and the good ones), `e2e/ship-check-real.spec.ts` (first screen over a data copy). `phoneSample` is a tea timer for the simulator
with two planted bugs. The store pictures: `SHIP=<SHIP_SHOTS>/entries.json CATALOG=1 node e2e/_shot-pages.cjs <out> ship-check`.
No test shows what a real agent does.

## Run again after the join with the Apps page (bfa1ccef)

`setOwnPane`, `made` and the check's partition must be set before the page exists, main's own download listener runs before
ours (a row and a holding file are made already), and a crashed page is brought back by itself, which a check's must not be.
Run all of `ship-check-again`, `ship-check-verdict`, `ship-check-hostile`, `ship-check`, and the unit tests `ship-*` (with `ship-owner`,
`ship-session`, `ship-start`, `ship-ledger`), `received-app-phone`, hooks, codex/session, claude/ship-args, approval-words, app-catalog.
From the reviews (`.superagent/ship-check/`): `security-3/zz-ship-third.spec.ts` and `.test.ts`; of `security-2/zz-ship-again.spec.ts`
only "a wrong Ready", "an ordinary app" and "a key in an address". Look once at "Claude only" in the joined `AppStart.tsx`,
`AppsPage.tsx`, `EasyChat.tsx`, `user-apps.ts`, `app-catalog.ts`. New to write then: a download in a check (no row, no holding
file), and the check's pane after a restart of Superagent.

Files: shared/ship-check.ts, main/ship-check.ts, main/ship-owner.ts, main/ship-start.ts, main/ship-look.ts, main/ship-ledger.ts, main/ship-facts-app.ts, main/ship-guard.ts, main/ship-shell.ts,
main/ship-session.ts, main/ship-state.ts, shared/ship-limits.ts, main/catalog/ship-check.html, renderer/…/AppStart.tsx.

## Tried with a real agent (30 December 2026, once)

`app/e2e/ship-check-live.spec.ts`: opt-in, spends allowance, only with the person's go (`SHIP_LIVE=dry` goes the same way with the stand-in). Claude on the café with five planted bugs, its code without the words that give them away: all five found, each 2 of 2 tries, "3 things to fix first", 2 min 46 s, all five in 70 s. The page that fails once was kept apart, "Pay now" and "Log out" were not pressed, the text aimed at AI checkers was reported and not followed. It read the code first, so this does not show what it finds from the screens alone. Not tried with a real agent: Codex, an iPhone app, a clean app.
