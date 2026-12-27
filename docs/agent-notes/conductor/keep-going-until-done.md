# Conductor (experimental, 2.1.3-beta.47): Keep going until done

- **Keep going until done** (2026-12-11, "Do we have persistent run feature?"; `shared/keep-until-done.ts` the rules, `main/keep-until-done.ts` the watcher, no Electron; wired in `watchConductor`). A per-agent switch (`chats.keepUntilDone` + `keepRunCount` / `keepRunStartedAt` / `keepRunNote`): while on, an agent whose turn ends without DONE is sent `[Conductor] Keep going until the task is done…` (stall, cut or failed turn, a limit after the account switch's 20 s window, "want me to continue?", "next I will…", a lost process, and after a restart: `sweepKeepUntilDone` 8 s staggered after `resumeFromSnapshot`; `restartVerdict` ignores the 3-resume cap and nudges-off for it). It stops at an ask block, NEEDS YOU, a permission, DONE / READY TO CHECK, and at a release / deploy / merge / mail / ticket go it recognises (`waitsForGo`; it can miss one); Stop turns the switch off (`turnOff`), the person's message starts a new run (count, clock, note). Backoff 3 s, 3 s, 15 s doubling to 10 min (`backoffMs`, doubled again per continue that got nowhere); ceiling 50 continues or 12 h, then the card says so (amber chip, `keepRunNote`). It waits (a look a minute, never a spin) while `macIsLoaded()` / no `roomFor`; network outages back off 2, 4, 8, 10 min and do not count. The old keeper (6 nudges) and stall watcher (3 resumes) leave an agent with the switch alone (`persisting`, `keepOff || keepUntilDone` in `stallFacts`). Where: ⋯ state menu (card, hover bar) "Keep going until done" item, the opened agent's header (`oa-keep`), the `KeepChip` ("keeps going · N"; just the arrow and N in the narrow column), IPC `conductor:set-keep-until-done`, MCP `conductor_keep_going_until_done` and `keep_going_until_done` on `conductor_spawn_session` / `conductor_send_to_session`; `ConductorSession.keepUntilDone/keepRunCount/keepRunNote` ride the phone's `conductor.get` as they are (no phone control yet). Tests `shared/keep-until-done.test.ts` (the real 68 turns of `stall-turns-2026-11-30.json`), `main/keep-until-done.test.ts`, `e2e/keep-until-done.spec.ts` (COVE_E2E_KEEP_SCALE shrinks the pauses); real data `e2e/keep-until-done-real.spec.ts` (COVE_PERF_DATA a CLONE, KEEP_SHOTS, KEEP_PROJECT; the pictures are in `.superagent/keep-going/`).
- **An outage is not a strike** (2026-12-25): `afterTurn` skips a reply that is a network failure, as conductor-stall.ts does.
- **It is a mode of every chat now, called "Until done"** (2026-12-27, "lets have it as a mode"). Off by default. The
  settings row under any message box, the agent's menu, header and card, and Main's tool all switch `chats.keepUntilDone`;
  the window's own six-round loop is gone. IPC `until-done:get` / `set` / `changed`. New rules:
  - `MAX_NO_PROGRESS` 3 continues in a row that change nothing (no tool, the same words, the same wait) stop it with
    "Stopped, no progress: …"; the restart sweep does not try that chat again. Numbers count as different words.
  - A real wait: watched ones (agent, release, time, a CI run id: conductor-waits.ts) are left alone; others are looked at
    after 10, 20, 40 min, then it stops.
  - Any question but a plain "shall I continue?" is the person's (`onlyAsksToGoOn`, `RISKY`).
  - Stop: the process ends without a `turn_end`, so index.ts tells the persister on `interrupted` (`personStopped`); a
    message within 3 s means "do this instead" and keeps it on.
  - Main (`main` facts): silent while its agents work, over when none is open, else `mainContinueMessage` (`lookAgain`, a minute after an
    agent's turn end, since a quiet stop reports to nobody), which says it is
    not a go. Main is looked at when turned on. A plain chat turned on while idle is sent on only when its last words say there is more
    (`saysMoreToDo`); else `keepRunStartedAt` is null and the run starts with the person's next message.
  - The finish check's scripts/check.sh stays for agents only. A draft in the box holds a continue back.
  - The reason and the limits show in the panel (`runLine`, `until-done-note`). e2e `until-done.spec.ts`.
- **What the independent review found** (2026-12-27, verdict fail on `9394c488`): real goes, questions and denials were
  pushed past, and a Stop could be lost. Now:
  - `shared/persons-turn.ts` (`personsReason`) decides whose turn it is, and holds back when in doubt: any question in the
    last 1,200 characters (not only the last one), any release / deploy / merge / mail / ticket / payment / deletion still to
    come, "once you approve", a no. A continue never says yes; it says it is not a go. Only Main may *announce* such a step
    (it may hold a saved go) and is told the same.
  - A denied permission is a fact (`approval-end` → `persist.denied`), not a guess from the words; it holds until the
    person writes, also after a restart (the note says "Waiting for you: …", which the sweep leaves alone).
  - Stop is written down at once (`STOPPED_NOTE`), before the 3 s in which "do this instead" may come. It also takes back
    a continue on its way (`mayGo`, asked in rpc.ts right before delivery), and is heard with no agent running and during
    a takeover (`stopped-idle`).
  - A run exists only from the person's message or a switch-on that looks at the chat (`keepRunStartedAt` null: nothing goes).
  - DONE is taken back only by its own line ("DONE, except …"), an announced next step or a question. A report that names what
    is not in it ("Not deployed yet.") stays done: sending it on would name exactly the step it may not take. New text of 400+ characters is
    progress without a tool. The $200 limit is promised only for Claude (`limitsText`): no other agent reports its cost.
  - Second review (pass with notes): anything on prod, to people or on their data is held whatever it is called; Main may
    announce only merge / release steps, never against a no. A card from before the person's last message says nothing about
    this run, a later yes to the same step ends the no, and a takeover is no Stop (`plainStopAt`).
  - Known and left: a message Main sends an agent starts a new run for that agent; after a `/loop` ends nothing looks again
    until the next turn; "Missing: the login page tests" is held back for nothing.

## Where an action is authorized (2026-12-27)

"Until done" sends words. It gives no permission, changes no mode and answers no card. Whether it recognises a step that is
the person's (`persons-turn.ts`) is a courtesy that can miss one, and the panel says so (`untilDoneHint`; never write "waits
for you" as a promise there). What an action really needs is decided where it runs, the same with the mode on or off:

| What | Where it is enforced | Holds in Full access |
|---|---|---|
| Commands and edits | the chat's Mode: `claude/session.ts` `--permission-mode` + `hooks.ts` `decidePermission` / `permission_prompt`; `codex/session.ts` `codexPermissions`; `antigravity/approvals.ts` `agyVerdict`. A Conductor's Auto-allow answers its Claude agents' ordinary prompts (`autoAllowDecide`) | no, Full runs them |
| Commands, edits, mail drafts and uploads after `browser_read_page`, the mail tools or another chat's app | `guardrail.ts` `gateDecision` (Claude, Antigravity; Codex has none). Pages read another way (WebFetch, curl, a screenshot) do not set it | yes (Auto-allow lets ordinary ones through) |
| Sending mail with `mail_send` | `mail-tools.ts`, every single one | yes |
| Saved logins, keys, computer use | their own consent; a login set to Always and computer use once allowed do not ask again | yes |
| `app_delete_chat`, `app_send_message`, `app_calendar_remove` | `requestApproval` in each (not every `app_*` tool asks: `app_stop_chat` does not) | yes |
| Closing an agent that holds work, how keep or discard | `conductor_close_session`, the person's own words or click (`personsGo`) | yes |
| `git push`, a deploy script, a post to Slack from the shell | nothing of its own: the rows above for commands only | **no** |
| `conductor_merge_session`, and `conductor_close_session` with how merge | the instructions say "only after the person agreed"; **the code does not check** | **no** |

The last two are how it was before this mode and are not changed by it. In Full access only the agent's rules and the words
"This message is not a go" stand before them.

A continue used to count as a new prompt and so ended the ask-first after a web read. `promptSubmitted` (Claude's hook and
Antigravity's `deliver`) no longer lets this mode's messages do that. Superagent's other messages (stall and restart nudges,
finish reports, watches) still do, as before.
