# Keys agents use and never see (2026-12-22)

"the agent pops up a text file and then I can safely paste the key there, and the agent cannot see it"

`ask_for_key` puts a box in the chat (`KeyCard.tsx`), plus `keys_list` and `run_with_key`. Every chat but routines, Mac
only: ordinary chats, a Conductor's Main and its agents. `shared/keys.ts` rules and words, `main/keys.ts` tools / IPC /
requests, `main/key-vault.ts` the store, `main/key-files.ts` file destinations, `main/key-run.ts` the command,
`main/key-hide.ts` the scrub. Agents are told in `KEYS_PROMPT` (prompts.ts).

- **Kept (default)**: `<userData>/keys.vault`, sealed like `logins.vault`. Open requests are in it too, without values, so a
  restart brings the boxes back. Keys are per project.
- **A file** (`save_to`, or one `variable` in a .env): any agent can read it, and the card says so. New files are 0600, put in
  place by link/rename, links resolved and shown in full. Replacing something, and a file git tracks, each need their own
  tick; main looks again at Save. Refused: system folders, our own data folder, `.git`, hard links.
- **The value** goes: a variable of the card (never the DOM, never the store) -> `keys:answer` -> vault or file. The clipboard is
  cleared if it still holds it. No log, notice, event or error may carry it.
- **run_with_key**: an argv, no shell. `pipe` = `/dev/fd/3` (kubectl takes it): not on disk, not in `ps`. `file` and `env` can be
  read by any process of the person's while the command runs, and the card says that. Printers, shells and inline code are
  refused. Asked with kind `login`: never Auto-allow; the phone answers with a signature (below).
- **Who may call** the three tools: only the chat's own agent process (peer-pid, as sign_in), or the real codex directly under
  an npm-installed Codex's node (`npmCodexChild`). A shell of the agent is one step further down and refused.

## After the security review (2026-12-22): keep these

An agent wrote `~/.curlrc` / `~/.kube/kuberc`, and a command the person had allowed sent the key to a second address.

- **Every card offers "Always allow", of one of two kinds** (2026-12-31, "always allow should always be possible"). PINNED, wherever
  `standingFor` can tell what runs: all the rules below. WIDE (`wideHash`) for everything else (npm run, a script that is itself the
  program, launchers, forms of kubectl nobody wrote down): exactly this command, folder, key and way of giving it, even when its code or
  files change. The card says that in one sentence, Settings names the kind, the vault keeps it (`wide`), and `isAllowed` never
  takes one for the other. A wide yes still counts when the command could later be pinned; a pinned one never becomes wide, the person
  has to press it on a card that says so. Below, "no Always" means "not pinned". Only without the Keychain there is no button.
- **Work an Apple Watch message started** (`isWatchTurn`, watch-turn.ts; security review 872): a kept yes of either kind does not count, the
  card says why and offers no Always, and a yes there is for once: nothing is kept or made longer. An unused late yes from other work does
  not count there either (`mark` starts with `watch`), and the other way round. The kept yes itself stays, for ordinary turns.
- **"Allow for 1 hour"** (`main/key-hour.ts`, 2026-12-31), for a script an agent is still editing, whose pinned Always would ask after each
  edit. The words of a wide yes (`wideHash`) plus the key ids and the ONE conversation. In memory only, never made longer, ended by either of
  two clocks (wall and monotonic), Remove, a quit, the key replaced or deleted, the chat closed, archived or deleted. A command is cut at
  its end, and looked at again before each one of a batch. Its answer is a channel of its own (`keys:allow-hour` -> `resolveKeyHour`, the
  app's own window, with the text the card drew), never the `trustRest` flag. Agents are not told of it by `keys_list`. It is given AT the
  press, and only when the program, code, files and keys are still those of the card (`same`); else nothing is allowed, not even once, and the
  chats say so, with no tick (`didNotCount`), also for a press after the call had ended. For a wide command only what `commandHash` reads can be compared.
  "Always allow" is kept at the press as well (`CardLife.onAlways`), also after the call had ended, and only for the code of its card.
  "Allow once" is looked at then as well (`onOnce`), from a phone too (`resolveSecureGate` says 'changed'): nothing is left of it.
- **The end of a command was seen** when the whole last line stands in every box that cuts it off, the decision card's own too: one that a
  fling only carried past does not count. The clean-up card is not drawn while a decision's card is up; it stays mounted with its ticks.
- **Three gaps closed after the review of the wide Always** (2026-12-31): inline code is also refused behind `--import` / `--require` / `-r`,
  as `--eval=…` and as a `data:` address (`inlineCode`); an Always taken back while a batch runs stops the commands that have not started
  (`stands`; a yes for this once runs to its end); one Always for two keys, removed at either, goes from both (`disallow` = `drop`).
- **After the review of the hour** (2026-12-31): a yes counts only for the key its card was drawn for, by id and `updatedAt` (a key pasted
  over keeps its id), also when it comes after the call had ended (`Question.void`). Archiving a chat or project and closing an agent drop
  their open cards (`dropSecureAsks`), as deleting does; every such question goes, a login's or a mail's too.
- **Inline code** (`inlineCode`, `SWITCHES` in shared/keys.ts) is read switch by switch: attached (`-cimport os`), behind a switch with a
  value (`NODE_TAKES` is node 22.23's own list), `perl -M…;code`, tsx / ts-node `-e`, `npx -c` and `npx tsx -e`, `data:` scripts. It is a
  nudge to use a file, not a wall (`-r` loads a file in node, ruby and bun, and is code in php; names with a version count, `perl5.34`): `npm exec -c`, `uv run python -c` and unknown programs still get a card, which shows all of the code.
- **TypeScript** (`loaderOf`): node with ONE `--import` / `--require` of the loader file of an installed tsx or ts-node, given as a path. Its
  real path has to be `…/node_modules/<package>/<known file>` and the whole package counts (`whole`). `--import` is read as an address:
  `%`, `?`, `#`, `//` are not taken. All other forms are wide. A tsconfig above the script's folder is a setting, not checked.
- **A use asks unless the person pressed "Always allow" on that card** (2026-12-29, "lets please add always allow please"; the
  first "Always" was removed in this review). The pinned kind is for ONE command to the letter (`main/key-always.ts`): program, arguments, folder,
  how the key is given, the files it names, and for a script the code in its folder (node_modules, linked folders and usual settings
  files too). Anything changed asks again. It counts for every agent of the project, and the card says so.
  - **Pinned for two things only** (four reviews each found one more program that starts another: `arch python3 x.py`, `lockf`, sqlite3's
    `.shell`, a kubeconfig with `exec:`). (1) python, node, ruby and perl running a file they are given, wherever the interpreter lives (a
    venv); not `-m`, `-S`, nor a script given another program to start. (2) The short list in `main/key-programs.ts`: kubectl, curl, aws, each only
    in the forms that start nothing and read no settings from a file. All else is wide. Never go back to a
    list of bad programs. psql is left out on purpose (`\!`, `\copy … program`, .psqlrc, service files).
  - **Adding a program**: read its documentation for every way it starts a program or takes settings from a file or the environment, refuse
    those forms, and add a row per form to `key-always.test.ts`. kubectl: `--kubeconfig` only as `{key}`, whose content has no exec,
    auth-provider or file names; no plugins, editors, diff, `-k`. aws: known services only, no `help`, no settings file as the key; its whole
    install folder counts (`whole`). curl: what `guardArgs` allows, the system's one only.
  - **Every word is one known to be good, or no Always** (review 6, after three rounds of new spellings; `isWatched`, `keyStandsAlone`,
    `plainWord` in key-programs.ts). A file: a plain full path, found by `namedPaths`, that is a regular file or not there yet. `{key}`: alone
    or right behind `name=`, `@`, `file://`, for scripts too (it becomes /dev/fd/3). curl: `curlValue` names what each switch may hold. A form
    that is missing gets added there as a good one; never add a bad one to look for.
  - **kubectl and aws have a table** (`KUBE`, `AWS`; review 7): each command with the switches it may have and what each takes. A command or
    switch that is not there gets no Always; add it there with its kind, from the program's own help. `ALWAYS_FOR_PROGRAMS`
    (shared/keys.ts) switches kubectl, curl and aws off in one place; scripts keep theirs.
  - **What a yes would not survive gets none** (review 8): a command that writes or moves a file it names (`lambda invoke out.json`, `s3 cp` to this
    Mac), except /dev/null. `aws --debug` prints the request, so it asks too; key-hide.ts knows Python's `\\'` spelling.
  - **Behind the `--` of the real kubectl's exec and run** words are paths in the cluster, never files here (`wordsHere`). Nothing else is cut: called name, path and real file must all be named kubectl and the file must hold kubectl's own text. Belonging to the system is not enough (`/usr/bin/python3 run x -- FILE`).
  - **A program counts by its real file** (`isReally`): the system's own, or one that holds the text only the real one has. A copy, a link or a
    script (pyenv, Homebrew's aws) under a listed name gets none. A program built to deceive passes; what is in the file is still pinned.
  - **A stricter rule raises `ALWAYS_RULE`** (key-vault.ts): what an older one gave leaves the vault at the next start.
  - **The question's mark holds the code's mark**: code swapped while the card is up is another question, and `same()` looks again after the yes.
  - **Swapped after the check and put back**: `stampOf` compares inode and ctime before and after each command; a change drops the Always
    and tells the person. It ran once by then. A folder moved away and back is seen by its ctime moving without its mtime; one also written in
    afterwards is not (a script may write beside itself, and that must not cost it its Always). The card says an agent could misuse it.
  - A late Always leaves no one-time yes behind; replacing, deleting or taking back drops unused ones (`dropGrants`).
  - Kept sealed in the vault, with a counter in the Keychain, so an old copy of the vault cannot bring one back.
  - Only the card in the app's own window gives it (the agent's chat, Main's strip, the agents' list), never the phone or the dot. Taken back in Settings -> Logins.
- **The surroundings are built up, not cleaned** (`keyEnv`): a new empty home per command, PATH, a few names. Never pass
  `process.env` on. It runs in an empty folder unless it is a project tool or `in_project`; then the card names the folder and warns.
- **`guardArgs`** (`shared/key-guard.ts`): curl, ssh, scp and psql have a list of ALLOWED switches; all others are refused. A list of
  bad ones let curl's `--expand-trace-ascii` and `--expand-config` through (re-review). Only add a switch that writes no file, reads
  none that is not on the card, starts nothing and names no other address. curl does not follow redirects. They find the real home
  without HOME, so `-q`, `-F /dev/null`, `-X` go first. wget, sftp and mosh get no key. Other programs have no list: the card and a yes.
- **The agent's words** (`what_for`, `agentSays`): quoted on the card as "Claude says:", 160 characters, plain text, its own
  quotation marks made single so it cannot end the quote and speak as Superagent.
- **`templateProblem`** parses an agent's template (js-yaml) and refuses exec, auth-provider and credential helpers.
- **A watchdog** (`/bin/sh` on a pipe only we hold) ends the command and deletes its folder when the app is killed;
  `sweepKeyRuns` does it at the next start after a power cut.
- What this costs: a kubeconfig whose own exec needs `~/.aws` or gcloud's sign-in does not work here, nor does a command that
  should save a sign-in (`docker login`). Proxy and certificate variables are not passed on.

- **Honest limits**: the scrub finds ordinary spellings (raw, URL, JSON, base64, hex, reversed), not `a-b-c` or a piece of a key:
  the card says "tries to hide". A command the person allows can send or re-code the key: their yes is the wall. Before Save the
  clipboard is readable by any program. An agent set on it can watch a `file` / `env` run, or replace a program in a folder
  the person's account can write to before it asks.
- A box waits 4 minutes inside the call; after that the agent is told by a message when it is answered. For that box the
  Conductor's strip, cards and Today offer only Open (`openOnly`). Keys are managed in Settings -> Logins.
- Tests: `shared/keys.test.ts`, `shared/key-guard.test.ts`, `main/key-run.test.ts`, `main/key-files.test.ts`, `main/keys.test.ts` (the review's attacks, with
  the real curl and kubectl); real data `e2e/keys-real.spec.ts` (COVE_PERF_DATA, KEYS_SHOTS: every project folder a scratch
  one, a made-up cluster, new random keys each run, a force quit, searches everything for the key).

## Allowed in the Conductor, on a short card (2026-12-30)

"this allow thing should be also on the main conductor no? and it could be more compact please"

- **One card, one request**: `KeyUseCard` is drawn in Main's decision card (`DecisionCard`, conductor/decisions-one-by-one.md), or in the chat itself
  in a project without a Conductor, always from the same `guardrailAsks` object (`keyUseOf`). `guardrail:resolved` clears every copy. The slim column and Today keep Open.
- **Why `openOnly` stays**: the strip shows one line and ⌘⏎ approves there, and `conductor:answer` checks neither the window nor what was
  shown. So `conductor:answer` still refuses keys. A yes goes only through `keys:use-answer` (`answerKeyUse` in hooks.ts): the app's own window, one
  request id, the exact text that was on screen, once. `guardrail:resolve` takes no yes for a key. The dot's window neither (`answerFromDot`): No, or Open.
- **A press of the mouse only** (`isPointerClick`, review #771): Return or Space on a focused Allow makes a trusted click too, but with `detail` 0;
  it answers nothing and the card says how else. ⌘⏎ at a key says so as well (`keyAtKeyCard`). Without a mouse: VoiceOver's own click
  (VO-Command-F5, then VO-Shift-Space), Mouse Keys, or the paired phone. Deny works from the keyboard.
- **The buttons must have kept their place for 500 ms**, counted anew after any answer in the window, for every card on screen: in the wide list
  the next card moves up under the pointer. Measured each 100 ms and once more at the press.
- **The short form** (`shortUse`, shared/keys.ts) is made in main and never sent back as the thing approved. **No part of a path is ever left out**
  (review #771: a made-up `~/…/bin/kubectl` read like the real one). Only the start is said shorter: `~`, and ‹project› for the project's folder, each
  standing for one folder, so two files never read the same; a word of the agent's with such a mark is put in quotes. The program is named from `/` or `~`.
- **The strong warning** also for a program this account could have changed (`main/key-place.ts` `replaceable`: the file, a folder on the way, a link). That
  is Homebrew's and nvm's too: true, since agents run as the person. The mild one is left for the system's programs.
- **"Allow for 1 hour" stands in the same box** (2026-12-31): the same press of the mouse, 500 ms, end of the command in view, in the chat and in
  the Conductor's card. `answerKeyUse(ask, yes, 'hour')` in the window calls `keysAllowHour` with the text that was drawn, never `keys:use-answer`,
  whose booleans cannot say an hour. Its line is `ShortUse.hour` (shorter under a wide Always, which says the risk already); all of it under Details.
  Answered, every copy says "Allowed for 1 hour" (`how: 'hour'`, not sent to the phone).
- **A yes counts once the end of the command was in view**, also after "Show all of the command", and in a window too low for the card.
- Opened, one box scrolls, a whole number of 17 px lines tall. Tests: `KeyUseCard.test.ts`, `lib/agent-guard-marks.test.ts`, `main/keys.test.ts`; real
  data `e2e/decisions-real.spec.ts` (COVE_PERF_DATA, DECISIONS_SHOTS).

## Answered from the phone (2026-12-27): use of a key, use of a saved login

"i should be able to do everzthing from ipad or ios man"

- The notice of the request carries the whole card (`ask`, `SecureAsk` in companion-protocol.ts): names and the exact command, never
  a value. A phone from before draws the notice's text; `approval.answer` (its old way) stays refused for these.
- **A yes is signed** (`main/secure-answer.ts`, `companion/secure-approvals.ts`): the phone's own P-256 key (Secure Enclave, Face ID /
  Touch ID / passcode for every signature) over this Mac, this phone, the request id, a digest of everything the card showed and
  `allow-once`. The first key a phone sends after pairing is kept (`devices.approvalKey`, sealed with the phone's id) and the Mac shows a
  notification; another one needs pairing again. The phone's id is the connection's, never the frame's.
- **The Mac decides**: `resolveSecureGate` is the only way in, takes one answer, and looks again at the waiting card, its text and
  its time. `resolveGate` refuses a phone for keys and logins as before. Never "Always" from the phone.
- **What it does not prove**: that the key really sits in a Secure Enclave (no App Attest). A hostile program paired as a phone could
  sign for itself; it needs the pairing, which needs the Mac.
- **The card is not the last thing in its chat** (2026-12-30, "I open to answer and it doesnt work"): it outlives the call, so the
  agent goes on under it. The phone's "Open to answer" shows the card itself, not the chat's end, and asks for it by its id
  (`approval.card`, `approvals: 2`) when its copy of the chat does not hold it. Asking for it answers nothing.
- A command over 60,000 characters stays on the Mac (`PHONE_COMMAND_MAX`). The key BOX stays on the Mac too: typing a key on the phone
  is designed, not built.
- **Waiting** (`main/secure-ask.ts`, `main/tool-call.ts`): Claude Code ends a silent tool call after 5 minutes, so with a phone paired
  the card outlives the call: 15 minutes, then "Expired" with Show again (24 h, only if nothing changed). A late yes is kept in memory
  for 10 minutes, once, for the very same command; the agent gets a message to call again. Hook questions wait 29 minutes
  (`hookWait`): the hook says how long IT waits and the card always ends first, because a hook that gives up reads as "allowed".
  The script asks again (`x-cove-late`) after its own time-out, and a held command is denied. Without a word from the hook
  (Antigravity, Windows, an older script) the injection check keeps its 2 minutes, phone or not; a permission has 580 s.
- **A hook that lost the app says no** (review, 2026-12-27): once the question went out, a quit, a crash, a hang or an HTTP error
  prints a deny, in `cove-hook.sh`, the PowerShell one and Antigravity's `curl`. Only "could not connect" (curl 7: the app is not
  running, nothing was asked) lets the tool go on; Antigravity's asking modes refuse then too. The words tell the agent
  not to run it again: with the app gone a second try would run unasked. The PowerShell script ran in PowerShell 7 on a Mac, not
  yet on Windows (`windows-paths.test.ts` does it there).
- **A yes is for the files as they were** (`main/asked-files.ts`): the mark holds what the command's named files and folders contain
  (scripts, `-f x.yaml`, `@body.json`, a project's package.json / Makefile / Dockerfile …; not the whole project for a `.`) and what an email's attachments contain. Changed while
  the card was up, or before a late yes is used: asked anew. Not followed: what a script loads in its turn (the card says so).
- **Stop takes the questions along** (`dropSecureAsks` on `interrupted` / `stopped-idle`): the open one, an unused yes, "Show again".
- **Nothing hidden on a card**: `visible()` (keys, logins) and `cardText()` (every other card, in `requestApprovalOutcome`) spell out
  whatever shows nothing, looks like a space or reorders text. Codex's commands are cut at 20,000 characters, and say so.
- `shared/fixtures/companion/secure-answer.json` holds both apps to the same bytes. Tests: `secure-answer.test.ts`,
  `companion/secure-approvals.test.ts` (replay, other phone, changed command, expired, answered at the Mac, old app), `hook-wait.test.ts`.

## Superagent's own key (2026-12-31)

The App Store Connect key of the Builds page is in `own-keys.vault` (`main/own-key-vault.ts`), not in keys.vault (builds.md). Settings lists and
deletes it; no agent tool sees it. Its text is hidden in what agents read, like the others. A file of its own because an app from before
writes keys.vault without what it does not know.
The scrub knows only vaults that were opened: `restoreKeyAsks` opens this one at every start, and a damaged one may not stop that.

## Why there is no yes yet (2027-01-02, "why i cant allow here?")

A command cut short on the card greys every yes until its end was in view, and only a tooltip said so. Now one row right
over the answers (`.key-gate`) says it: "See all of it before you allow." with the button **Show all of the command**, then
"Scroll to the end of the command to allow.", then nothing. The button only opens the text: it is no answer and no look at
the end. It stands on the left, over Deny, and the row keeps its place when its words go, so no Allow lands under the
pointer. The greyed answers point at the line (`aria-describedby`); opened by a key, the keyboard goes on in the text. Four
answers on a narrow card stand two and two. In a window under 560 px the row and the gaps are smaller: the command needs
the room (`decisions-real.spec.ts`, 500 px). Tests `KeyUseCard.dom.test.ts`, `KeyUseCard.test.ts`, `allow-right.spec.ts`.
