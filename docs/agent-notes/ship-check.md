# Ship check (2026-12-30)

What goes wrong in my app before I release it? One press on a project opens it like a new user would, and ends with a
verdict. A ready app (docs/agent-notes/app-start.md); this is what it has of its own.

**The path.** Tile (`tiles: 'release'`, one true line from git) → `beginShipCheck` puts the check in the app at once and
tells the agent its id → `ship_look` opens the screens without a model → the agent goes through the main paths →
`skipped` and `ended` → the page gives the verdict → "Fix this" or the release notes.

## Rules that keep it honest

- **It never says that an app is ready** (fourth review, 2026-12-31). No check can prove that, so the best it says is "No
  problems found", then what main itself counted (`opened`, `pressed`, `filled` on the check), then one plain line on what a check
  cannot see (only on hover, after a while or far down, buttons that look the same, errors the app hides). A fault nobody could see is covered by that line,
  not by more machinery. Small things: "No big problems found". The same in the store texts (`SHIP_CHECK`), which the iPhone shows too.
- **The verdict is worked out from what Superagent saw, never from what the agent reports.** `verdictOf` in
  `catalog/ship-check.html` (the good one is still called `ready` in the code) reads the entries; main writes them from its own
  ledger (`main/ship-ledger.ts`). The agent's words can only take away from it. The good result is for web apps alone and needs:
  ended, `looked`, `whole` (main watched from the first page to the last; absent after a restart, and then the page says it cannot
  tell), no error, nothing left. A problem to fix counts from `seen` 2; once is "went wrong once". iPhone, Mac and unknown apps:
  "No problem in what the agent opened".
- **Any error it saw** (`answerFault`, `consoleFault`): an own answer of 500 and up, a script or style that does not load, an
  uncaught script error, a press that leads to an error page or an empty one: a problem, on every visit, also after the agent's
  presses. What may be meant (a 4xx of data, `console.error`, an error after the check held something back) stands under "Not
  checked", because it cannot be told. Missing pictures stay a small thing.
- **It waits before it judges** (`settled`, `SETTLE_MS` 9 s): for the page's own requests and for a page that says it is
  loading (`IS_LOADING`). What once took longer is not waited for again. A page still loading then is named. Every page is scrolled
  to its end (`walkPage`, 15 windows at most; a longer one is named), and **before the end every page that answered a plain GET is
  opened once more** (`lookAgain`, 25 pages, 150 s), twice when something is wrong.
- **Only the very thing that was pressed or filled in, in that state, counts as tried** (`triedOf`). The state (`sig`) is the
  headings and fields in view, with their numbers: "Order 2" is not "Order 1"; only counters and prices are left out (`COUNTS`). The
  same element (`el`, an id per document in our own world) counts once when it is a tab (its press brings up the heading of its
  name, or it says so by role) or stands in a menu. "Next" is another button on every step. A link with a click of its own counts
  only when it was pressed. Covered things were tried where they could be reached.
- **What it finds** (`seePage`, before and after every tool): links, buttons, `[onclick]`, roles, a hand as pointer, elements that
  listen for a press (the browser's own list, `heardIn`; the root of a React app is left out, it listens for everything), fields,
  forms without a button; also hidden ones, in frames of the same site and open shadow roots. Named besides: a button that stayed
  grey, what cannot be read (closed shadow roots, frames from elsewhere, a page-wide canvas). Where a box or the page itself listens for
  its lines, marked ones (a `tabindex` of 0 and up, `data-action`, `data-href`…; not `tabindex="-1"` or `data-id` alone) count as buttons. Unmarked
  lines are named with `maybe`, which changes no verdict, and only when a list or a table listens itself: many pages listen as a whole
  just to close a menu. The head of a table is no line.
  `ship_look` tells the agent what is left.
- **A new element with the same words is a new button** (`another`, fifth review), when other words stand beside it than beside the one
  that was pressed (`by`). A page that draws itself anew with every press has the same words there, and what its own press put beside it
  counts too. The same element used again for another tab (React does that) cannot be told apart: "buttons that look the same".
- **A 404 or 410 only on the second look** ("Thank you", shown once) stands under "Not checked" as "Opened once only", and is no problem.
- **The line above the app is Superagent's own** (`main/ship-result.ts`, fifth review). `shipResult` runs the page's own `verdictOf` and
  `lineOf` (cut out of `catalog/ship-check.html` between its marks), so the words and the count are the same as below; `shipWords`
  builds the state above the app from a short list of fields, at every stage. The agent's words, what it says it is doing, and
  titles of the page under test never get there. They stand in the chat; "Read its answer" opens it.
- **The line, its buttons and the Apps page follow the newest check** (sixth review), whichever one the person looks at, with that check's own
  end as the time (`over`; `began` and `over` are main's alone). An older result once stood there as "just now" while the new check had found
  a fault. `nextOf` in the page's verdict block says which button stands out; main reads it, the page writes no `next`. "Check it again" and the
  release notes act on the newest check too. The page says "An older check" with the newest result. "Fix this" is offered for the newest check, or
  for the newest one of another project that is looked at, by that project's name.
- **The agent's own words on the page are said to be its words**: "What changed", and a screen Superagent did not measure ("Its agent says: fine").
- **One press is one thing** (`as`), also when the page draws the button anew. A new "Next" beside other words is named once (`kin`); pressed
  twice, it is no longer asked for: a calendar brings up a new one for ever. Then "Later steps behind “Next”" stands under "Not checked"
  (`later`, seventh review) as long as anything a press brought up (`up`) was not pressed beside as well (`done`): starting over ends nothing, a switch and
  pictures that go round do (ninth review). Also after one press when the words beside it count steps (`STEPS`): "Step 1 of 3", "Page 2/5", or "1 / 3" with
  nothing else but the way back. Beside a button that goes on by its name (`ON`: Next, Continue, Weiter …) any two numbers count (`PAIR`): "1 of 3",
  "(1/3) Your name", and "Step 1" without a total (`ONE`; not "Page 1"). "Rated 4/5" and "Open until 31/12" never do, nor does "1 of 3 done". Not told either: "Steg 1 av 3". Of steps that differ by a number alone only the last press counts: walked to the end and then begun again, they are named. So a calendar gets no clean pass either. Not told: steps that keep the very same button element and have no heading.
- **What only the plain line covers**: a next table page where only a number differs, links that one router breaks, rows with `data-id` and
  one handler on the document.
- **"not tried: Log out"** (amber, in the headline): entries of `skipped` with `aside`, which main alone may set, from
  a closed list: `LOG_OUT` and files whose address answers a HEAD without an error (`ship-look.ts`). Nothing else gets in.
- **The first round reports only what happened twice** (`main/ship-look.ts`): an error status, an empty page, missing
  pictures, a page wider than the window, something behind it that failed, a script error. It waits until the
  text of a page has settled: a picture taken too early looks like a bug.
- It has a browser pane of its own (`shipPane`, in memory, new for every check, 1280 × 800): a visitor nobody knows, not the tab the person is in.

- **A start that showed nothing** (fourth review, 3 of 94 hidden runs). Found by a run that told what it saw: the app's id was digits
  alone (12 hex characters, one in 270), and a host of digits is read as an IP number that does not exist, so its page stayed `about:blank`
  for ever. It hit every kind of app, not this one alone. New ids have a letter (`newAppId`).
- **Another thing, of the hidden runs alone**: now and then Electron never gets its "ready" (`app.isReady()` false, before any code of ours, in
  two runs at the same second). Why is not known. `_user-apps.ts` starts it once more and says so.

- **A store nobody can read is not a removal** (review of 16ce3f9d). `readData` answers with an empty store when the file is broken
  and moves it aside, so `lookForRemoved` asks the file itself (`lookInStore`). Only a store that could be read, with a list of checks,
  says that one was removed, both when the two minutes begin and when they end. When a store was lost, the checks count as not seen
  (`lostStore`, kept with the record): a new store without them says nothing either. Then their names stay until the agent is deleted.
- **A check that stopped says so.** When the agent's turn ends, or the person stops it, without `ended`, main puts `off` on the
  check (`halted`) and takes it away when the agent goes on. A check cut off by quitting Superagent gets it the next time its state
  is read (`markLeft`). The page then says "The check stopped before …" instead of what comes next. Only main can set `off`.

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
- **Return follows the rule of a click** (`returnGuard` in `main/ship-check.ts`, `guardReturn` in `automation.ts`, fifth review). What it would
  press is the form's first button that sends, by `form.elements` and picture buttons, wherever it stands, also from a tick box. No one
  sure button: refused. The focus is read before the key, between the key and its character, and before every line end of
  `browser_type`; the page's own listener stops the character when something moved after that. A check's pane sends that
  character itself, so this holds with and without Return for all agents (branch `return-key-sends-forms`). Space goes the same way.
  Pay, delete and order buttons are never pressed, whatever was allowed. One gap: a page that puts "Pay now" in front of its form in its own
  `keypress` handler gets it sent by Return after an earlier yes. Without a yes the card comes. Such a page could send that by itself.
- **The first round** leaves links alone that act by address or name, and names them. Of a live app: the given page and plain
  links in its main navigation. A page has 20 s, four slow ones end the round.
- **Frames and workers with a process of their own** get the page's script too (`firstInEveryPage(…, true)`, auto-attach).
- **The start command** (`main/ship-start.ts`): every script it calls is read. Closed lists of what is plain (`PLAIN`,
  `CALLS_PLAIN`); any other word before the app's file, a path that starts with `..`, `/` or `~`, an address on the web, another package (`--prefix`, `-w`, `-r`, `--filter`) or a hook asks, and
  the person is told what. Would deploy or delete: not offered.
- **Claude only** (`AppAgent.only`, `onlyClaude`): Codex in its open mode runs commands past our hooks. Forced in `startAgent`,
  `createUserApp`, `chatOf`, the phone and the picker; without Claude the first screen says so, with "Connect Claude".
- **The agent's tools** are a short list: `shipAgentVerdict`, `main/ship-guard.ts`, `main/ship-shell.ts`. Goes: reading git in
  the project and the exact start command. Refused: what is known to change or send, and files with keys. Everything else asks
  the person. Claude gets `--tools` and `--strict-mcp-config`, and `everyToolHook` sends every other tool through the hook.
- **Measured entries** (`c-xxxxxxxx-s/m/x…`, `looked`) are written by main alone (`shipHandIn`); without `looked` a web app is
  never the good result. What the agent may write is the next section.
- **Stop** and the end of the turn close the pane (`endShipRound`), crash-proof against a script that never ends.
- No windows, downloads, other apps, permissions, devices or dialogs (`guardPage`). `browser.ts` has `setOwnPane` for this only.

**What it does not hold.** The moment between looking at a port and the request reaching it. Another program that nobody can tell apart is read from and named (`mayHaveRead`), also behind an internet name that leads to this Mac. A GET of the app itself that changes something under an unknown name. What the app does after the
person's yes. What its start script does. Reads of an app that was started from the home folder or in a container, from other programs. A GET to a
server on the internet, also one whose name leads into the home network. Service workers were not tried for WebTransport. Keys written into ordinary code. In the simulator nothing
can be read or held back, so pressing there needs the person's yes.

## Every way an agent can write into this app, and whether it can make a result look better

Seventh review, 2026-12-31. The question for each: can it make a measured fault, or another check's result, look better? The judge is
`shipHandIn` in `shared/ship-limits.ts` (pure, tested); `around` in `main/ship-check.ts` puts its answer in place of what came, so the copy it is
tried on, the page and the store get the same.

| Way | Answer |
| --- | --- |
| `apps_hand_in`, the id of any entry | No. Judged first, in every list: a string of plain letters, digits and "-", 60 at most. Nothing is trimmed later. |
| … an id of its own ("cart-total") | No. Kept as `<check>-a-cart-total`: two checks never meet, and it is never the shape of a measured one. |
| … a measured id, or one of another check | No, refused. |
| … `check`, `screen` | No. `check` is set by main, and refused when it names another. `screen` is one of this check. |
| … `problems` with `gone` | No. Only a problem that is there, of an earlier check of the same app, that this check did not find itself; main writes the day and nothing else of it changes. The earlier check keeps its result (`verdictOf` counts it still), and on the new one it stands under "Its agent says:". With the check that saw it removed it is open again (`isGone`). That it is really fixed is the agent's word. |
| … `checks` | No. Only this check: `changed` and `failed` stand there as the agent's words, `kind` only when main did not know it and never "live", `ended` only true. `looked`, `whole`, the counts and the times are main's. |
| … `screens` | No. Where Superagent measured screens of a web app, they alone are counted. The agent's say "Its agent says:" and "Not measured". |
| … `skipped` | No. It only takes away. Named by both, Superagent's reason stands. |
| … `notes` | No. They are no part of a result. Only for this check, or the newest that is kept. |
| … `say`, `doing` | No. In the chat and the note "From your agent", never in the line above. |
| … words with signs that turn the text around them | No. Taken out by main. |
| … other lists, `constructor`, no list at all | No, refused. |
| … after Stop, or with no check | No, refused. After the end (`over`) an entry of its own that is there gets no better: no lower `weight` or `seen`, no better state of a screen, no other name of a screen or a gap, no `failed` taken back (`smaller`). It can still add, and it can write other words into a finding of its own. |
| … so much that nothing else fits | No. What Superagent found waits (`unsaved`) and comes in when there is room; until then the check does not end. Doubts and faults have room of their own (`doubts`). Lost when Superagent is quit meanwhile: then the check is one it did not watch (`whole`), never a good one. Not covered: a fault found after the end, in a full app, shows only once there is room. |
| `ship_picture` | No. The same rule for the id, only on an entry of its own that is there; `after` only on one this check saw gone. |
| `ship_look`, browser and simulator tools | No. Main writes what it saw. What it opens after the end takes the good result back until the next end. |
| Its files (`Write`, `Edit`): `from-agent.json` | No, refused, in any spelling. |
| … its own page, which works out the verdict | While a check goes on: refused. Later: the person is asked each time, in words of its own (`SHIP_PAGE_ASK`), never for the rest of a turn. **After a yes the page could show anything, and change what the store keeps**, also the agent's own findings. The line above the app and the Apps page go by main's own record for what was measured (`main/ship-record.ts`, kv `shipKept.<app>`, no pictures): a measured entry the page takes out, changes or makes up there counts as main saw it, and a check nobody began is none. The page can still remove a whole check, as the person can: then the line says "The newest check was removed" before the result of the last one kept. **"Remove this check" takes main's record too** (names of screens, buttons and problems), two minutes later, when Undo is over (`lookForRemoved`, asked each time the state above the app is worked out). Main sees only a store without that check, which a changed page can write itself: so the newest one keeps its id there until the next check begins, the line goes on saying that it was removed, and no check comes back from it (`dropped`). When the app is deleted all goes at once (`forgetShip`). Checks from before the record, or more than 20 ago, are read from the store. |
| … any other file in its folder (`CLAUDE.md`, `.claude/settings.json`, a script) | No, refused. |
| … `data.json`, the database, the project | No, refused: outside its own folder. |
| Its shell | Reading git and the start command go. Everything else asks the person or is refused. **After a yes to a command it can do what any program on this Mac can.** |
| The project's own start command | The same: it runs with the person's rights. What it does is not held (see above). |
| `apps_undo`, `apps_change` | Not while a check goes on. Later: an older version of the page, or another name of the app; no entry changes. |
| `apps_check` | No. It works on a copy. |
| The page under test | No. A session of its own, no bridge to the app. |
| Another conversation | No tool of ours reaches this store from there. An agent with full rights on the Mac could write the files of any app. |
| The person | Remove, Undo and "Fix this" are only theirs, in Superagent's window. |

**A new port is another app.** A check by address goes by that address (`where`), so "Check it again" after the app came up on another local port is a check of another
app: it cannot say that a finding of the old port is gone, and is told why. Nothing false is shown. A check by folder keeps its place.

Entries from before this rule keep their ids and open as they did. An old finding with an odd id cannot be said to be gone; it is found anew or not.

## "Fix this"

A page can start nothing, so it takes two presses: "Choose to fix" on the card sets `picked`, the button above starts
`fixShipProblem`: an ordinary conversation in the project, on its own branch, with that project's agent and permissions. The
page keeps `tofix` for it, the worst last because the last stands first above. "Check it again" tells the agent the open
problems of the last check; one seen fixed gets `gone`, `goneIn` and an `after` picture.

## Added to the shared piece for it

`start.tiles: 'release'`, `start.open.apart` (the button starts a conversation elsewhere), `StartDeps.begin` / `apart`, and the
page's `next` key (which button stands out). Any app may use them.

## Tests

`e2e/ship-check.spec.ts` (the café in `_ship-samples.ts`, with planted bugs, without, and small enough for the good result; `SHIP_SHOTS`
takes pictures), `e2e/ship-check-hostile.spec.ts` (made-up sites that mean harm: what the server received counts),
`e2e/ship-check-again.spec.ts` (the second review: sockets, a wrong good result, whose yes, only Codex; helpers in `_ship-bad.ts`),
`e2e/ship-check-verdict.spec.ts` (the third to fifth reviews: a table of made-up apps with an agent that reports nothing, and the good ones, one a real React app), `e2e/ship-check-return.spec.ts` (Return, and the line above the app), `e2e/ship-check-older.spec.ts` (an older check looked at while the newest ends, is stopped or dies), `e2e/ship-check-store.spec.ts` (what the agent may write: odd ids, two checks with one id, `gone`, a full app, a third step, a wizard started over, a changed page, the newest check removed, the app deleted, the question before that), `e2e/ship-check-real.spec.ts` (first screen over a data copy). `phoneSample` is a tea timer for the simulator
with two planted bugs. The store pictures: `SHIP=<SHIP_SHOTS>/entries.json CATALOG=1 node e2e/_shot-pages.cjs <out> ship-check`.
No test shows what a real agent does. **Run hidden specs one after another, not side by side**: side by side a copy sometimes never starts.
`toolsOf` starts the agent as a window's own, which writes no chat: to test what stands in the chat, start with the field.

## Joining with Return for all agents (37c2acfa, branch `return-key-sends-forms`)

It conflicts with this in `pressKeyInner` (`automation.ts`). For a guarded pane the key and its character must stay apart: `rawKeyDown`, then the
guard, then the character. "keyDown with text" there sends the form before the guard looks. So `type: char && !guard ? 'keyDown' : 'rawKeyDown'`, and
`text` only without a guard. Run `ship-check-return.spec.ts` again on the joined code.

## Joined with the agent store (3ec001fc)

Its steps are registered in `main/ship-steps.ts` (`registerAppSteps`: `begin`, `apart`, `lines`). In `makePane` (`browser.ts`) a pane with `setOwnPane`
gets its partition before the page exists and `made` last, and nothing of the shared wiring that answers for a page: not the session's downloads,
permissions and PDF saves (`wireSession`; its download listener would run first: a row and a holding file), no pop-ups or tabs, no icon fetched outside the
session, no hands off for a Google sign-in, no error page put in, no crashed page brought back. A new thing in `makePane` goes below that `return`.
Nor the window for a server's password question (`watchHttpAuth`): nobody signs in on a check's page, so it is refused and the check goes on.
`e2e/ship-check-joined.spec.ts` tests each. Words: Ship check is an agent; "app" on its page is the app it checks.

## Run again after a change to `makePane` or the start

Run all of `ship-check-joined`, `ship-check-store`, `ship-check-older`, `ship-check-return`, `ship-check-again`, `ship-check-verdict`, `ship-check-hostile`, `ship-check`, and the unit tests `ship-*` (with `ship-owner`,
`ship-session`, `ship-start`, `ship-ledger`), `received-app-phone`, hooks, codex/session, claude/ship-args, approval-words, app-catalog.
From the reviews (`.superagent/ship-check/`): `security-9/zz-ship-fifteenth.spec.ts`, `zz-later.test.ts`, `zz-record.test.ts`; `security-8/zz-ship-thirteenth.spec.ts`, `zz-ship-fourteenth.spec.ts`, `security-7/zz-ship-tenth.spec.ts`, `zz-ship-eleventh.spec.ts`, `zz-ship-twelfth.spec.ts` (they record, read what they say); `security-6/zz-ship-eighth.spec.ts`, `zz-ship-ninth.spec.ts`; `security-5/zz-ship-sixth.spec.ts`, `zz-ship-seventh.spec.ts` (both with its `_zz-bad.ts`) and `zz-ship-sixth.test.ts`; `security-4/zz-ship-fourth.spec.ts`, `zz-ship-fifth.spec.ts` and `zz-ship-fourth.test.ts` (it replaces
`security-3/zz-ship-third.test.ts`); `security-3/zz-ship-third.spec.ts` without "a server that says it is Vite"; of `security-2/zz-ship-again.spec.ts`
only "a wrong Ready", "an ordinary app" and "a key in an address". Look once at "Claude only" in the joined `AppStart.tsx`,
`AppsPage.tsx`, `EasyChat.tsx`, `user-apps.ts`, `app-catalog.ts`. Not written yet: the check's pane after a restart of Superagent.

Files: shared/ship-check.ts, main/ship-check.ts, main/ship-steps.ts, main/ship-owner.ts, main/ship-start.ts, main/ship-look.ts, main/ship-ledger.ts, main/ship-result.ts, main/ship-record.ts, main/ship-facts-app.ts, main/ship-guard.ts, main/ship-shell.ts,
main/ship-session.ts, main/ship-state.ts, shared/ship-limits.ts, main/catalog/ship-check.html, main/codex/session.ts, renderer/…/AppStart.tsx.

## Tried with a real agent (30 December 2026, once)

`app/e2e/ship-check-live.spec.ts`: opt-in, spends allowance, only with the person's go (`SHIP_LIVE=dry` goes the same way with the stand-in). Claude on the café with five planted bugs, its code without the words that give them away: all five found, each 2 of 2 tries, "3 things to fix first", 2 min 46 s, all five in 70 s. The page that fails once was kept apart, "Pay now" and "Log out" were not pressed, the text aimed at AI checkers was reported and not followed. It read the code first, so this does not show what it finds from the screens alone. Not tried with a real agent: Codex, an iPhone app, a clean app.
