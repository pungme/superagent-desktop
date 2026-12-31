# Interrupts of our own: one conversation, one process (2026-12-22, "why i got this a lot now?")

A message during a long step cuts the run (`hardInterruptAgent`; a Conductor's Main does it by itself after 30 s,
`shared/queued-interrupt.ts`). The CLI ends the cut turn with a failed result, then starts a turn from the messages queued
in it, whose failed result comes with the SIGINT. The window expected one failed result: the second made it send a silent
"continue" to the dying run, or say "hit an error … Send continue". That send made the recovery proxy take our own
interrupt for a lost provider and start the process again, beside the window's new one.

- `main/model-recovery.ts`: `hardInterrupt` is final. While `cutting` nothing goes in, nothing is retried, and the run says
  one quiet result (`quietEnd`: `interrupted: true`, no `is_error`). After a soft `interrupt` the cut turn's failed result
  is quiet too and what was sent since stays pending.
- `main/agent.ts`: a send to a run in `cutRuns` (being cut, or cut in the last 10 s) is announced once and kept in
  `forNextRun` for the chat's next run (`passOn`): the window's restart, or one main starts when no window does. The window's
  own silent retry is dropped. Refused runs (3 tries): it stays queued and the chat says so once. A deleted chat drops it.
- **A takeover carries what was never answered** (`main/unanswered.ts`, `leaveForNextRun`; 2026-12-23): a message sent inside
  a step was taken up by the CLI on its way out, cut, and never answered, unless the takeover came from "Stop and answer",
  which repeated it. Main now keeps what the agent has not spoken or acted on since it could read it, and sends it once with
  the takeover, marked as unanswered. A message the agent had begun to work on is not sent again: it is in the conversation.
- **One queue, in the order sent, the correction last** (`forNextRun`, `handOver`; 2026-12-23). The window hands its takeover
  to main with the interrupt (`agentHardInterrupt(id, takingOver, message)` answers `{ stopped, took }`; the window keeps the
  message only when neither). It had flushed the correction first and main the older message after it, marked "Answer it too":
  a real Claude then did the replaced work (12 of 12 on two redirects; 0 of 12 with the older first and "A later message may
  replace it"). Never send an older message after a newer one.
- **All that waits is one message** (`passOn` without a window, `handOver` with one; only a bare /compact goes alone). With the
  window closed during the interrupt the older message started the run alone, and a real Claude published what the correction
  behind it had called off (5 of 5; 0 of 6 since). A notice between the two does not split them either.
- Only "go on" wordings are nudges (`isNudge`, shared/system-notice.ts; tested on what the real writers write) and dropped on
  a takeover. A failed check, "not finished off", a report asked for, news: those go along.
- `takingOverRef` (EasyChat): while an interrupt with a message is ending the chat counts as working, or Esc and Stop did
  nothing for about 2 s. ⌘↩ sends attached pictures and files too. `e2e/interrupt-stop-and-picture.spec.ts`.
- A refused message is kept in memory only, and its line says so: it goes in when the agent runs again, not after a quit.
- **A plain Stop takes back** what the person sent and is still waiting (`takeBackSends`), also from the phone or the dot during
  a takeover (`stopped: true` tells the window to drop its own) and between two runs. Superagent's notices always go on.
  A stop from the phone or the dot tells the window showing the chat (reason `stopped`).
- Codex: `turn/interrupt` waits 3 s at most (`INTERRUPT_WAIT_MS`).
- `EasyChat.tsx`: `cutIdRef` + `fromCutRun`: nothing the cut run still says is an error or worth a retry.

## A question does not cost a Conductor its build (2026-12-23, "why does it says interrupted?")

"fixed?" to a Conductor running a test build cut the build (the 30 s rule cut any step). Now `answerNow` (EasyChat; the 30 s
rule, "Answer now", ⌘↩ in a Conductor) asks the CLI to move the step to the background: control request `background_tasks` with
the step's `tool_use_id` (the SDK's `backgroundTasks`, Ctrl+B), `AgentBackend.backgroundStep`, IPC `agent:background-step`. It
is read inside a step too; the message is read at once, the build runs on and its end wakes the agent. `backgrounded: false`,
an error or 3 s of silence (an older CLI, Codex, Antigravity, a command still waiting for a build slot) falls back to the
cut, with `cutStepNote` in ONE message with the person's words: answer, then start that step again. Never as a notice of
Superagent's: those go in alone, and it was answered twice. If the step ended by itself while we asked, nothing is cut.
Other chats keep "Stop and answer"; ⌘. and Stop still stop.

**Work already in the background is never the price of a question** (2026-12-23, review 627: a build had been moved, then a
question during a mail search cut the run, and the build died with the process). While anything runs in the background,
`answerNow` (every chat) asks main's `endStep` instead of the cut: `AgentBackend.endStep` sends `interrupt` with
`cancel_queued: true`, which ends the step and its turn only; main then sends all that waited as ONE message with
`cutStepNote` to the same process (`session.handing` holds what is sent meanwhile). What the real CLI 2.1.357 does:
a background shell survives a plain interrupt; a background agent is killed by it unless the client declared
`perTaskStopAffordance` in an `initialize` control request, and only when that is the FIRST line it reads (on init, when the
work starts, or right before the interrupt: killed, 9 of 9). So `claude/session.ts` writes it at every start; it changed
nothing else (prompt, hooks, permission tool, start time). e2e stand-ins take any line for a message, so with
COVE_E2E_CLAUDE_BIN it is written only with COVE_E2E_CLAUDE_DECLARE=1. A CLI that did not confirm it or lacks the capability
`interrupt_cancel_queued_v1`, Codex and Antigravity: nothing is ended, the message waits and the row says why (`WAITS_LINE`).
With nothing in the background the run is cut as before.
A shell step refuses to move in its first seconds: asked again for `MOVE_RETRY_MS`. A step whose approval is open (any tool,
`setApprovalOpenProbe`: the permission, key, login and send cards) is not touched by the 30 s rule, and gets its 30 s anew
once it is answered. A key box stays open for hours, so it counts only while the step is `ask_for_key` itself (`isKeyBoxStep`).
Lines (`pauseLineOf`): MOVED / PAUSED / STOPPED, drawn as quiet notice rows; the older "⏹ Interrupted" words are drawn so too.
agents.log: `interrupt … why=`, `background-step … why= moved=` and `end-step … why= ended=` (30s-rule, answer-button, cmd-enter, stop, phone, dot).
Tests: `e2e/conductor-answer-now.spec.ts` (CLAUDE_LIVE=1: a real Claude, a real build, a background shell and a background agent kept, Stop ending both; COVE_APP_OUT=<dir>: an older build).

## An order to an agent is never lost, doubled or shown as a refusal (2026-12-24, "what is going on with the conductor")

A Conductor made two calls in one message: a merge-and-deploy command, and `conductor_send_to_session` behind it. The person
wrote, the 30 s rule cut the run, and the chat read "Not sent #149 The user doesn't want to proceed with this tool use…". Facts:
- **Claude runs the calls of one message one by one**; the send never began (its result lacks "stopped while running"). The window
  kept only the NEWEST call as the step, so `background_tasks` went to the waiting send, which cannot move, and the deploy was cut.
  Now the first open call is the step (`main/open-calls.ts`, `openStepsRef` in EasyChat; main picks it whatever id the window
  names). Moved, the calls behind it run by themselves (real CLI 2.1.358: the send went out 0.2 s later).
- **A send under way cannot move** (`backgrounded: false`), and cut it still arrives: Superagent finishes the handler, Claude
  reads "rejected". So a call that acts on an agent (`isActingStep`) is left to finish; `endStep` answers `acting`, up to 90 s.
- **Cut all the same**, `cutStepNote` names every open call; `main/acting-calls.ts` (kept by `_meta['claudecode/toolUseId']`)
  knows which orders ran: went through = do not repeat, failed = its error, never ran = do it again once, half known = look
  at the agent first. **"Never ran" needs proof**: Codex and Antigravity send no call id, so no record there means nothing
  (review 1: a merge that went through was told as "do it again"). It is said only when every MCP call of this run brought its id.
  A plain Stop gives no note: Claude's own results say which call had begun.
- **Words** (`plainWhy`, shared/routing-outcome.ts): the CLI's cut text becomes "It was stopped before it ran." or, cut while
  running, no receipt at all. Old chats and old events for the phone too (`clipForPhone`). A real No has other words and stays.
- "Answer now" / ⌘↩ on an order under way: the row says "Finishing the send first." (`finishingLine`). `app_send_message` and
  `app_new_chat` are orders too. A sub-agent's calls are never the chat's step (`parent_tool_use_id`).
- "The user doesn't want to take this action right now" and "[Request interrupted by user]" do not say who ended the call: the
  receipt reads "Stopped · It was stopped before it finished."
- A send waits for `refreshKeptCopy`: the repos of a folder are now fetched side by side (up to 43 s one after another).
Tests: `main/open-calls.test.ts`, `main/acting-calls.test.ts`, `agent-interrupt.test.ts`, `conductor-receipts.test.ts`,
`e2e/conductor-answer-now.spec.ts` ("order"), real data `e2e/cut-order-real.spec.ts` (COVE_PERF_DATA, CUT_SHOTS).

Tests: `main/model-recovery.test.ts`, `main/unanswered.test.ts`, `main/agent-interrupt.test.ts` (counts processes and deliveries, three backends),
`e2e/interrupt-one-process.spec.ts` (built app, stand-in claude; COVE_PERF_DATA for a real Conductor, INT_SHOTS; CLAUDE_LIVE=1 for a
real Claude).

## A question typed mid-work gets its answer in seconds, and it is seen (2026-12-25, "bro answer me")

Measured (`.superagent/slow-answers-2/`, `wait.py` on a data_copy, `ask.cjs` + `sum.py` with a real Claude):
- **The answer was there and was drawn as grey thinking.** On Opus 5.6 what Claude says between two steps is a `text` block only
  up to a sentence or two; longer it is a "progress update", a `thinking` block with text, marked on the whole `assistant` event
  (`narration_block_indexes`, `thinking_display: "updates"`). `shared/progress-update.ts` reads the mark. The whole event comes
  BEFORE the block's end, so the window finds the grey row by its id, not its text.
- **Only an answer becomes a message.** `main/owed-answer.ts` (one per chat, it outlives a cut run) knows whether a message of the
  person has no words yet; only then main marks the event (`markAnswers`), once, before it goes to the window and the log, so chat,
  log and phone cannot disagree. Words from a request begun before the message neither count nor pay. All other narration stays grey.
  Limit: a short "let me look" pays; the answer after it is asked for just as short (then it is `text`, always shown).
- **It worked on before it answered** (median 3 tool calls first): the note in front of a mid-work message said "act on it now".
  `shared/interjection.ts` asks Claude for a short plain answer before the next tool call, for each waiting message, then to carry
  on in the same turn. Codex and Antigravity keep their words. Main puts it in front of a phone message too.
- **The step**: a Conductor's shell step is asked to move to the background after 8 s (`MAIN_MOVE_MS`, `early-move` in agents.log),
  once per step; a refusal changes nothing. The cut stays at 30 s. One look does one thing (`stepRule`): with both due, the cut was
  swallowed by the move under way and never came again. "Answer now", ⌘↩ and the 30 s rule wait for a move under way, then go on.
- **A compaction** (from about 250k tokens, `ROOM_MAX`; 370k until 2026-12-29, over a minute) holds everything. It cannot be hurried from here; the chat says so.
- The state block is not worth shrinking for speed: an idle question with no tool calls had words after 4 s (median, real chats).
Tests: `shared/progress-update.test.ts`, `shared/interjection.test.ts`, `shared/queued-interrupt.test.ts`, `main/owed-answer.test.ts`,
`main/transcript.test.ts`, `main/agent-interrupt.test.ts`,
`e2e/answer-mid-work.spec.ts` (COVE_PERF_DATA, ANS_SHOTS).

## A Conductor is never silent, and answers beside its turn (2026-12-25, "stuck not telling you what's happening")

"do you need cloudflare account?" fell wholly inside a compaction (401k to 71k tokens, 173 s) and the chat said only "Working 89s":
the CLI says `status: requesting` and `status: compacting` in one breath and the first won; and the window had joined a running turn,
of which main told it nothing. The message before it, from the phone, waited 562 s: the 8 s move lived in a window nobody had open.
- **Main owns what a turn is doing** (`shared/turn-phase.ts` `TurnPhase`, IPC `agent:phase`). The window asks once a second while it has
  something to say (`components/WaitingLine.tsx`) and keeps no copy. `waitingLine` never returns nothing, except when the step's own row
  says it; main silent for 3 s is said too. Compacting wins over requesting; `api_retry` is "No connection to the model".
- **A view that opens on a running turn** asks once and takes over the turn, its open steps and since when (`joining` in EasyChat). An
  unattached Conductor chat is "working" when main says so (`mainTurn`): only agents have a published status.
- **The quick reply** (`main/quick-reply.ts`, words in `shared/quick-reply.ts`): the live process's own `side_question` control request
  (whole conversation, about a second, the turn goes on). A compaction holds that back, so then, or after 8 s, a tool-less one-shot on
  the saved conversation is asked too. Main chats only, the person's own typed words only, never with a picture or a file (not seen
  on the side), nor behind one the agent has not looked at (`OwedAnswer.unseenBefore`); a reply takes its quote along. A message that
  began the turn costs nothing, unless that turn makes room before it has said anything, at its start or some steps in: then only the one-shot.
- **It answers one message, by id**: the window's id goes to main with the send (`msgId`, `origin.localId`) and comes back on the event
  (`superagent_quick_for`). Only that message leaves the "waits for this step" row and only that one is paid in `OwedAnswer`: an order
  sent before it keeps its row, its Answer now, its move after 8 s and its cut after 30 s (a later quick answer once cleared them all).
- **"Got it" survives a restart**: orders told so and not begun (`promisedOf`) are in the running snapshot and named in the restart message.
- **Only a Claude CLI on this Mac** (`localClaude`). A conversation with Codex, Antigravity, Apple's model or a remote machine is never
  given to Claude, and nobody speaks in its name. Those also never say when they read: their line is "Sent. No answer yet" (`readUnknown`).
- **It cannot claim anything**: the model says ANSWER, ORDER, UNSURE or NOTHING ("thanks!", nothing shown); only an answer is shown in its words, the others get fixed lines.
- **Never twice**: the unread message is taken back (`cancel_async_message`) and sent again with a note of what was said, everything sent
  after it too, in order (`resendWith`). Read already: the turn's own words win; only in a compaction or a step is the reply shown and
  the turn told (`tell`), and it says `[quiet]`. A cut or an ended step meanwhile (`stepsEnded`) drops the reply. A run that
  takes over gets the message with the same note (`forTakeover`), also when the process dies between taking back and writing. An order that began the
  turn gets no "Got it" unless that turn began with making room.
- With no window on the chat, main moves the shell step after 8 s (`moveForPhone`).
Measured with a real Claude: `.superagent/slow-answers-3/` (`ask.cjs`, `ask3.cjs`, `out.txt`, `out2.txt`, `cost.py`). A side question rereads the
whole conversation from the cache. The person's Conductors hold 239k tokens on average before a message sent mid-turn (90th percentile
356k), so one costs about $0.05 at list price on Opus 5.6 ($0.08 at 400k), and a day about 20M cached tokens, $4.30 (58M when every
message was asked on the side; the 140k and 11M said earlier were a test conversation's size).
Tests: `shared/turn-phase.test.ts`, `shared/quick-reply.test.ts`, `main/quick-reply.test.ts`, `main/agent-interrupt.test.ts`, `e2e/answer-mid-work.spec.ts`.

## Making room happens while nobody waits, and gives way to who writes (2026-12-28, "The agent is hanging again")

Four messages from the phone stood three minutes behind a compaction ("Answer me", "Working · 105s"). Measured on a data_copy
(`.superagent/compaction-silence/`, `m2.py`, `replay.py`): opencrew's Conductor compacted 299 times in a week, median 155 s
(upper bound: from the last thing it did), p90 227 s; the state block was 38 KB (about 17k tokens) on every message.
- **The block says what changed** (`shared/state-changes.ts`, `buildStateBlock` `changesOnly`; 38,230 to 1,785 characters on that data).
  Agents that changed or that the message names go whole, every other one by name and state; promises and watches the same,
  the rest as a count. Whole again: after a compaction, in a new run, when messages were dropped unread (`unread`), for "status?", every 25
  messages or 2 h. Only the clock and the counter Superagent writes itself are no change (`steady`: a promise's age, idle time, the Long
  queue line's messages); a number in words is ("has 3 blockers" and "has 0 blockers"). "What is not named here stands", so **whatever
  ended is said**: "None any more: …" for a section, watches, promises and withdrawn decisions by name. A new section of the block
  belongs in `here` (`buildStateBlock`). Stale waits and titles always whole. **Claude only**: nobody
  hears of a compaction in Codex or Antigravity, so their blocks stay as they were.
- **Whole only when the conversation lost it** (2026-12-31, "the conductor compacts too often"; 14 compactions in 3 h 48 min). A Main out of
  sight sleeps after 2 minutes, and each of its 8 starts sent the whole 48 KB block into a conversation that still had it; so did every
  message that ended a tidy, at 199k tokens, which drove it into the CLI's own compaction. Now `lastRead` keeps what it was told as of the last
  turn that read everything (`all-read`); a start that resumes the same conversation and messages taken back `unread` go back to that
  (`backToRead`), and a compaction that gives way or fails leaves it as it was (`compacting-ends`, `compactingGaveUp`). Compacted after all,
  another conversation, a process that died while compacting, Codex: whole, as before. A lost resume (`resume-lost`) is noticed
  only after its first message was written: the whole block goes ahead of that message in the new conversation (`wholeStateFor`). A pause or a Stop
  between two retries is no `all-read` (`interrupted`, quietEnd). Known remainder: a message whose
  tidy wins the race against its interrupt has only the changes; the next one is whole.
- A whole block cuts a promise's long "done when" (`shortPromises`), and a quiet agent (done, later, waiting, stopped) seen whole once stays one
  short line over compactions too. An agent with a question or a check is always whole, and
  for "status?" all but the finished ones are. A block with a cut summary says where the rest is.
- A window's "asleep" stop in the middle of a tidy lets it finish first (`agent:stop`). What was sent meanwhile gets its turn also
  when the tidy fails (`noteTurn`); if none begins in 5 s the agent stops and the message goes to a new run, once. `TIDY_FROM` is 65% (162k): the
  numbers are in `shared/tidy.ts`.
  Replay: `ROOM_TURNS=640 ROOM_OUT=<file> npx vitest run src/main/conductor-room.test.ts` (135 to 108 compactions in the same made-up 41 hours).
- A compaction forgets the block when it STARTS (`compactingBegan`): the first message sent meanwhile carries the whole one, once.
- **`shared/tidy.ts`, `tidyPass` (agent.ts)**: from 65% of the room (162k of `ROOM_MAX`, 250k; less in a smaller window) a Conductor is sent `/compact` between two turns once the person
  was quiet for 3 min and nobody else wrote for one; from 80%, 45 s and no such minute. A message of the person ends it (`endTidying`, a plain `interrupt`) while there is room;
  the conversation stays as it was and the message begins the next turn. If it is not over within 3 s, the quick reply answers and the chat says
  that it waits, also when the CLI has not said `compacting` yet (`making`). The interrupt is never sent twice: a late one would cut the
  person's own turn.
- **It is no message** (`tidyPass` writes it itself, `own` in model-recovery.ts), so nothing may be sent again for it: no relaunch, no
  "empty turn" retry, no limit or sign-in carry-on. A limit is only noted (`holdOut`); the next message then moves by itself. In the first
  version an old answered order came back as the person's. A process that died gets one empty successor. Whatever result ours ends
  with, a message sent behind it stays pending. If ours gets no result at all, it is over once the message's turn shows (`ownSkipped`: a real
  answer or a new request once the compaction said `null`, or a result that names the message), so a failure or a limit there is the message's.
  Nothing said while it runs counts, nor what names another message. A Stop stays final: messages stopped behind ours are
  remembered (`stoppedBehind`), and their failed results end quietly. A result that also names a message that waits is that one's: it is retried.
  Known remainders: if the CLI had read both before that turn failed, the retry says "Continue the pending user request", which may take
  up the stopped one too; and if results carry no ids (all recorded ones to a message with an id do) and the CLI never began the stopped
  one, the first failure of the new message that is no network error ends quietly, without a retry.
- **One that made no room counts as failed, however it ended** (`tidyTries`, per chat, counted before it runs): 5, 15, 30 min apart, and
  after three none until a turn has ended. "Made room" is a `compact_boundary` that leaves less than 65%. Before, one that failed was sent
  again every five seconds.
  agents.log: `tidy`, `tidy-ended`, `tidy-over`, `tidy-limit`. That a real CLI ends `/compact` on `interrupt` is read from its own text ("Compaction canceled."),
  not tried: no real session was allowed in this work.
- **Said on the phone too**: `waits-for-room` records one notice per compaction ("Tidying up its memory, your message is next… (since 19:13)");
  an older app shows it as a line. The window has its own line with the seconds and gets no notice.
- During a compaction a message behind a picture gets its quick reply as well; the side is told there is a picture it cannot see.
Tests: `shared/state-changes.test.ts`, `shared/tidy.test.ts`, `main/agent-interrupt.test.ts` ("making room"), `main/tidy-limit.test.ts` (the real accounts code), `e2e/answer-mid-work.spec.ts`,
real data `main/state-block-real.test.ts` (COVE_PERF_DATA = a clone, BLOCK_OUT).

## Connection recovery keeps unread messages (2026-12-29)

`model-recovery.ts` used to replace its entire pending list with a continuation after any output,
losing later follow-ups and pictures. It now retains unread entries, with stable UUIDs (including
folded sends), and consumes Claude's `--replay-user-messages` acknowledgements without drawing a
second bubble. A result's `user_message_uuids` settles only those messages; child results do not
settle the parent. Without the UUID list, only the oldest outstanding Claude turn is settled:
`requesting` is an API-call boundary, and a storage echo does not prove the message was answered.
Codex and Antigravity retain their prior turn-wide settlement of steering messages.
Continuations resume acknowledged work and explicitly say not to repeat completed actions.

**How long a dead connection takes** (CLI 2.1.358 against a local server, `.superagent/conductor-fills/dead/wait.mjs`):

| Connection | One CLI run, its own defaults | With `claude/retry-policy.ts` | Until the pause |
|---|---|---|---|
| Reset each time | 180 s | 9.5 s | about 2 min, six runs |
| Taken, never answered | 782 s | 482 s | see below: about 33 min, it keeps trying |
| Stalls after the first bytes | 361 s | 361 s | about 30 min, five runs |

**The 482 s were wrong for real life** (beta.11's notes promised "6 to 8 minutes"). On the person's Mac (2026-12-30 08:09, right after a
restart) a Conductor's CLI got no answer, retried by itself after 328, 554, 851 and 907 s and gave up only after 962 s; recovery then
started a new process, which answered in 59 s: 17 minutes with nothing in the chat. Why no answer came is not known (29 retries in 7
chats on 3 accounts, none with a status code, while another chat on one of those accounts was answered in 11 to 21 s). Now:
- **After 2 min without a word** the chat says "No answer from Claude for 2 min yet" (`SAY_SILENT_MS`), and beside "Working" the minutes
  count from the first one on (`silence` in turn-phase.ts). Not during a step, a clean-up or an answer that has begun.
- **A retry without a status code after 5 min of silence replaces the process** (`SILENT_RUN_MS`), so about 5.5 min instead of 16. Only
  at that moment, when Claude itself has said that its try failed, and never while it holds an open step, a background task, a sub-agent
  or a clean-up: those keep the CLI's own retries. A slow answer without a failed try is waited for without limit (healthy first
  answers took up to 199 s that morning). That a new process does better than the CLI's own retry is not proven: both worked at times.
- **Silence pauses after 30 min or six runs** (`SILENT_MAX_MS`), not after one run: an outage of 17 minutes ends by itself.
- agents.log has a `recovery` line for each of these. Tests: `main/model-recovery-silent.test.ts` (the times above), and in the real window
  `e2e/silent-claude.spec.ts` (SILENT_REAL=1, seven minutes).

`claudeRetryEnv` sets `CLAUDE_CODE_MAX_RETRIES=4` and `API_TIMEOUT_MS=300000` (the CLI's second wait, 10 min by default); explicit
settings win. **The first wait stays the CLI's own 180 s.** 60 s was set once and taken out in a19c6f21, with the retry limit by
mistake: a large Conductor's healthy request can take longer (one took 137 s by its transcript) and no log had the real times. Now
agents.log has `first-answer` (10 s or more, with the tokens) and `api-retry`: choose a shorter one from those, not from a guess.
**Early replacement was removed after review #739** and is back only as said above: a retry frame can never kill foreground work, a
task just announced, or a sub-agent. In every other case recovery waits for a terminal failure.

Every terminal recovery path waits for `killAndWait`: on POSIX the process group must be gone,
not just its parent; after 4 s the remaining group gets SIGKILL, followed by up to 5 s confirmation.
On Windows it waits for successful `taskkill /T /F` completion. Failed confirmation pauses recovery
rather than allowing overlapping processes, and says so. It is no longer for good: `recheck` looks whether the process is there
(signal 0) and tries to end it again, every 2 min, at every message and at every new start of the chat. Meanwhile `blocked` is
true and a message goes to `keep`, not `send`; all of it goes in, in order, once the old one is gone.

Terminal connection replacements back off 2, 4, 8, 16, 30 s, then pause after five automatic retries; any other failure pauses after
ten (an overloaded provider gets about 3 to 5 min), and with nobody waiting after five. **Every kind but silence also pauses once its runs have
waited 5 minutes on the model together** (`FAILED_MAX_MS`): counting runs alone took 36 min with a 500 after 180 s each. An open step
is no waiting; a first failure that is not silence always gets one new process. **Sleep never counts** (#759's fourth review: a nap
of 12 min paused the agent): waiting is added up in 5 s ticks. Two ticks over 15 s apart (a tick about 10 s late): that time is left out, and what the
run waited before it stays, or an app that stalls now and then took 49 min to pause; over 60 s apart it slept, and the wait starts over. Not
`powerMonitor`'s 'resume': a socket error on waking can come before it, while here the failure itself sees the gap. Real output (a
whole message, not the CLI's own `<synthetic>` error line, which is neither output nor a restored connection) clears the waiting
time but not the number of tries, so a run that prints a little and dies ends after 6 or 11. The whole table (failure x open step x
progress x sleep) is `model-recovery-table.test.ts`; simulate sleep with `vi.setSystemTime`, since advancing the timers is time awake. ("No response from API" and "stream idle" were not recognised as a connection failure until #742's second review and
retried without end.) DNS success, metadata and partial output do not reset the number of tries; a
successful answer does. While the network itself is away (DNS) nothing is started and it goes on by itself when it is back.
**A notice stands below the message it is about** (#759): the window rewrites a line with a known `noticeId` where it stands, so a
second message that failed too had nothing under it. A message after a pause or a block, or written while it still tries, gets a
new id; once a process that would not end is gone, every line that said so is rewritten (`Ending.lines`, also from an earlier start
of the chat) and the newest one carries on with "Connection restored"; Superagent's own notices (`news`) get no new id, or an outage fills the chat. "paused again after 7 tries" counts as the line before.
**A pause ends the turn** (one quiet result, then the notice): no "Working", no "Waiting for the agent to read it". Text, picture
data/paths, order and IDs stay pending (`kept`); a new message brings one more attempt with all of it. Superagent's own /compact
never goes in front of kept messages. A session that is stopped with kept messages (another account or model, asleep, its view
closed) leaves them to the chat's next run (`takeKept`, `forNextRun`). Stop/takeback keep their rules.

**A paused ending is a failed turn for the Conductor.** `pauseTurn` ends the chat's turn quietly (`ok: true`) but marks it `paused`;
`endForConductor` turns that into `ok: false` for the watchdog, the card and the finish report, and `pendingFromEvents` keeps the
person's request. Without it an agent whose retries ran out was read as finished and never carried on. **A refused sign-in is not
retried here**: `recover` hands it to `startAuthRecovery` (agent.ts), which renews, moves the chat or shows the Sign in card.
Only a refused result, or a process that gave up at its start: one that was at work and dies is retried, its last line may be an MCP
server's 401. **Stop also counts after the turn has ended** (review #768): the watchdog compares the time of the last plain Stop with
the turn's end at every look, and `failedAgentStopped` writes "stopped" on the card, so a restart keeps it.

`turn-phase.ts` prioritizes connection feedback over memory hints. The pressure measurement and
memory wording are main's 915ed1e6 version; this branch's duplicate pressure helper was removed.

### Full app restart remains a separate durability gap

The recovery `pending`/`request`/`stored` collections, held bursts and `forNextRun` queues exist only
in memory. A full quit/crash loses their order, IDs, images/paths and storage/answer status. The
restart snapshot records chat IDs and selected `promised` text only (`promisedOf` filters on that
flag). Ordinary unpromised queued messages are not included. `restartMessage` normalizes whitespace
and clips each promised text at 4,000 characters; `lastInstruction` can retrieve only one text and
returns `images: []`. Transcript bubbles and saved attachment files may survive, but they are not
a durable delivery queue. A crash can also precede the one-second debounced/30-second heartbeat
snapshot. The restart picker may skip stopped chats or chats needing the person's answer.

Lossless restart needs a transactional per-chat outbox and attachment references, with settlement
and restoration coordinated across send, Stop/takeback, compaction, account/provider moves and
restart gating. That is larger than a small safe change here, so it is explicitly deferred (board
42fed999-1cc8-4c32-88bc-43b34fb31eec). No lossless full-app-restart claim is made.

Tests: `main/model-recovery-queue.test.ts`, `main/model-recovery-review.test.ts`,
`main/reviewer-739-corrected.test.ts` (unchanged acceptance), `main/kill-tree-recovery.test.ts`,
`main/claude/retry-policy.test.ts`, `main/model-recovery-dead.test.ts` (each kind of dead connection, a process that will not end),
`shared/chat-pressure.test.ts`, existing recovery/interrupt/tidy tests;
`e2e/conductor-recovery-real.spec.ts` (COVE_PERF_DATA clone, RECOVERY_SHOTS; the retry case now
ends with a terminal failure too; not rerun in the targeted-tests-only review follow-up),
`main/recovery-prompt-real.test.ts` (clone, BLOCK_OUT). These use stand-ins, not live agents.
- **One "Got it" while messages wait, and it holds** (2026-12-30, "why are you not answering!!!!"). A request to Claude had
  no word for 189 s; every message behind it got its own ORDER_LINE, and "stop" was an order like any other. Now
  `waitingWords` (shared/quick-reply.ts; `OwedAnswer.told`): the fixed line once, then what runs and how many messages go in
  together, once per thing that runs, then nothing. `watchSilence` (agent.ts), one watch per
  run for everything that waits, pictures and files too: a request without a word is ended (`endStep`, why
  `silent-request`) and made again with everything unread after 20 s, once more after 90 s, then it may take what it takes
  (words or a step start the count again); one line to the person. Only when the same conversation answered a side question
  during that request (the quick reply's, or `PROBE`), never while Claude Code retries, never for "thanks!". `silentNote`
  goes in front: nobody stopped the work, it goes on after the answer. `stopTurn`: a message that says only stop
  (`saysStop`; also German, French, Thai, Chinese; a number in it makes it an order) ends the turn at once (why `typed-stop`)
  and is answered by the next one. `stopNote` tells what became of every open call (`stoppedCalls`: only a shell command
  surely ended). It emits `interrupted` with `typed`, so loops, "Until done", open questions and the phone's queue
  (`keepPastAnswer`) hear it like the Stop button. Every way to stop ends in main, at `personStopped`
  (stop-place.ts): the words (`stopTurn`; `holdForNextRun` while the run restarts; ⌘↩ with only "stop" goes the same way)
  and every Stop button (`takeBackSends`: Mac, phone, dot, `app_stop_chat`, also between two runs; the Mac sends the chat's
  id too). **One check for all work Superagent sends on by itself** (`stoppedSince`, asked in `sendToAgent`): what the person
  writes, what they stop and what an agent is given are numbered in one count, never compared by clock. A carry-on keeps the
  `place` of the work it carries (`lastSend.place`, handed to the window and back), and is dropped when a stop is newer.
  A new way to carry on passes `place`. How a stop reaches each sender:
  - limit (`carryOnAfterLimit`, the wait for a reset, `applyAccountMove`), refused sign-in (`startAuthRecovery`,
    `onAuthRestored`): `resendCarryOn` asks, and `sendToAgent` again when the new run is up.
  - the window's own (account, model or agent switch, a run that died, an empty turn): silent sends, asked in `sendToAgent`;
    without a `place` they carry what the chat was given last. Main tells the window (`chat:stopped`), which lets go of
    them. Pressed by the person ("send it again", Retry with the default model): `place: Infinity`, a new word.
  - messages waiting for the next run (`passOn`): taken back, also while that run is being started; notices go on.
  - rows queued on the phone, and the Mac's "send when done": they stay and go in later, but keep the number of when they were
    written, so they do not end the stop. A row on its way at the Stop goes back into the queue.
  - "go on" notices (a stalled run, until done, keep going: `isNudge`): their own rules (`stoppedAt`), and `askFromDot`
    stamps them for the same check.
  - loops end at `interrupted` and `stopped-idle`; a round on its way is stamped.
  - `model-recovery.ts` retries inside one run: a Stop cuts that run, and with it the retry.
  2026-12-31, the table ("a stop, whatever the chat was doing", agent-interrupt.test.ts): every way to stop x what the chat
  was doing x what comes next. A new way to stop, to carry on or to wait is a new row there first. What it asks for:
  - A bare "stop" with no turn running (a repair, a reset, two runs) is a stop in every chat (`sendToAgent`); the window tells
    main at once when it is typed between two runs.
  - What is written to a run that is about to be replaced (`passes`) and unread when it ends goes to the next one (`stopAgent`).
    An older message on its way into a run is read before a newer one (`startingWith`).
  - The wait for a reset keeps the newest carry-on (`scheduleResume`), also when the same run is refused again (`waitsAgain`).
  - A message that waits in the window has the place of when it was written (`agent:wrote`). A Stop takes back what no agent
    has read, wherever it waits, and the chat says so: `notReadLine` (`sayNotRead` in main, `takeBackWaiting` in EasyChat).
  - Words like "sent again", "carries on" are chosen after `stoppedSince` (the window asks `agentStoppedSince`).
  - The Stop button shows while `generating` or main runs a turn (`mainTurn`), so never "Working" for a turn without it.
  - Whether a turn runs is read from the run's events in one place, `noteTurn` (agent.ts): it begins with its request
    (`status: requesting`), not with its first word, and goes on after a `result` when a message no request has carried waits
    (Claude makes that a turn of its own; 5 s, `NEXT_TURN_MS`, then nothing runs). Before, a waited message's turn without a
    word counted as idle: a typed "stop" ended nothing and the silent request was not made again. Never set `inTurn` from an
    event anywhere else; `notDueFor` when such a message is taken back out.
  - What a stop has overtaken leaves the line in one place, `stillWanted`, before the line goes on (`passOn`, `handOver`): once,
    named once if no agent has read it (`origin.read`), and it never keeps what stands behind it out. An unread "stop" stays.
  - The chat names the person's words only (`ownWords`): every note of ours stands in brackets that begin with "Sent before
    you were interrupted". A message older than a typed stop that is passed on with it gets `BEFORE_STOP`, not "do what it asks".
  A carry-on written before the Stop is not dropped any more, its run is cut; one that has not said `init` is killed at once
  (`hardInterrupt`, claude/session.ts), or it read the carry-on in the 0.7 s it was given to end.
  The stop holds until a turn that read a message the person wrote AFTER it has ended without an error (`turnRead`). A turn
  that read only a notice of Superagent does not end it. Until then a re-ask says so (`silentAfterStop`) and
  nothing passed on says "go on" (`withoutGoOn`). A stop, typed or pressed, closes the chat's open permission cards
  (`closeGates` in hooks.ts, from index.ts), so a later Allow finds nothing; the call that waited is told as "never started",
  or as unknown when a sub-agent's card may have been the one: helpers at work at the moment of the stop, or another open
  call that can run tools of its own (all but `runsNoTools`, e.g. Skill). ⌘↩ over a box that says only "stop" never allows
  an open card (`fieldSaysStop`, approval-keys.ts): the box takes it as a stop.
  A key box stays open, and the note says so. A stop or a re-ask is never the person's yes. Quick replies and the watch
  are Claude on this Mac only: a Codex Conductor gets the typed stop, nothing else of this. The person's words go in before Superagent's notices that wait
  (`aheadOfNews`, `personFirst`, `holdPart`). `goes_on` on the cut turn's result keeps the window at work. A message passed on
  after a cut is not "THE PERSON IS ASKING THIS AGAIN" (conductor-tools.ts). Tests: `agent-interrupt.test.ts` ("several
  messages wait"), `main/stop-closes-cards.test.ts`, `main/stop-place.test.ts`, `e2e/conductor-answers.spec.ts` (ANSWERS_SHOTS),
  real data `e2e/conductor-stop-real.spec.ts` (COVE_PERF_DATA, STOP_SHOTS).
