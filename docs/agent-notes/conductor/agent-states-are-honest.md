# Conductor (experimental, 2.1.3-beta.47): Agent states are honest

- **Agent states are honest** (`shared/conductor-state.ts`; set after cards showed DONE for a
  proposal awaiting a go, builds still running, and agents queued behind the load gate). Groups:
  Needs you · Working · Waiting · Done · Closed (no Idle group: stopped-but-unfinished is Waiting).
  `agentStatus` is the one place and returns a short reason: closed > open approval > turn running
  > ask block or plain-text question > a person/Conductor mark > live
  background tasks/Monitors/sub-agents (`backgroundOfChat` in companion/reaper.ts via
  `setBackgroundProbe`; Working, never Waiting or Done) > keeper about to nudge (`keeper.pending`) > review >
  the state judged from the last reply (`judgeReply`, saved at each turn end in
  `chats.conductorState/StateWhy/StateBy/StateVersion`). Done needs a finished report and nothing
  alive; commits only on its branch read "Done · not on main yet". Reasons are a word or two
  (`waitReason`: build slot, CPU, e2e run, CI, deploy, review, a reply, background task, not
  finished), shown as "Waiting · build slot" (`stateLabel`). `judgeReply` reads the worker's status
  line first (DONE / NEEDS YOU: … / WAITING ON …, asked for in every brief by `guardDelegation`
  with `STATUS_TOOL_RULE`, which holds the text line as its fallback); unsure is never Done. Bump `STATE_RULES_VERSION` when the rules change:
  `recomputeStates` re-judges older rows on start. A user message clears marks and the keep-going
  note. `ConductorSession.state`/`stateWhy` are the truth; `status` keeps four values for older
  phones (`legacyStatus`); the overview (sidebar, phone, companion `conductor: 4`) counts the same
  states. Marks: `conductor_mark_session` (Main), `conductor:mark` (card's Mark done / Not done).
  Waiting's look (calm cyan, hourglass, slow breath): `agent-state.css`.
  **Needs you = a request with choices, answered on the card** (rules v4, 2026-11-30; v3 had let a
  plain-text question through and users opened agents that asked for nothing). Only two things are
  Needs you, both from a real pending object, never wording: an open permission prompt
  (`PendingApprovals` in main/pending-approvals.ts: opens with the hook's `approval`, ends with its
  `approval-end` AND with the agent's turn end) and an ask block (`pendingAsk`: question, options,
  `next` = one line on what happens after the choice, from the block or the sentence before it).
  Everything else is never amber: a plain-text question (`endsOnQuestion`) makes an unfinished agent
  "Waiting · your answer" and a finished one Done; a NEEDS YOU status line without an ask block is
  Waiting; "needs your go" wording, a proposal, an old saved needs-you and Conductor's keep-going
  note give Waiting/Done plus a quiet "Check this agent" (`check`). The card shows the request
  itself (`ConductorCardAsk.tsx`): question, option buttons, "Other…" for an own answer, the next
  line; permissions get Allow / Deny. One click sends it like a click in the chat (`conductor:send`
  / `conductor:answer`) and the card leaves Needs you at once with "Sent: …" (`lib/card-answer.ts`
  keeps the answer until main catches up or it expires; a failed send shows the request again
  with why). Opening an agent that has a request lands on it (`cove:show-request`: EasyChat scrolls
  the live ask / permission into view and flashes it). There is no second Needs you banner anywhere
  (the strip `FleetAsk` in an opened agent was removed). Every brief carries `ASK_RULE` (ask blocks
  with 2-4 options and a `next` line; permissions via the approval card); Main is told to send a
  plain-text question back to be re-asked as an ask block. **Phone** (companion `conductor: 5`):
  `ConductorSession.ask` ({question, next?, multiple, options:[{label, hint?}]}) and `.approval`
  ({requestId, preview, line, risk?, root?}) are on every `conductor.get` session that needs you;
  answer an ask with `conductor.send` {chatId, text} and a permission with `approval.answer` {id,
  approve}. Progress shows no phase guess for a stopped or asking agent, Done is 100%, and the
  number never repeats "needs you". Tests: `conductor-state.test.ts` (real replies in
  `shared/fixtures/needs-you-finished-2026-11-29.json`), `pending-approvals.test.ts`,
  `card-answer.test.ts`, `conductor-card-ask.test.ts`, `e2e/conductor-answer-card.spec.ts`;
  real data `e2e/conductor-needs-you-real.spec.ts` (COVE_PERF_DATA, NEEDS_SHOTS, NEEDS_LABEL,
  NEEDS_BEFORE + COVE_APP_OUT for an old build). Real-data check:
  `e2e/conductor-states-real.spec.ts` (COVE_PERF_DATA, STATES_SHOTS).
