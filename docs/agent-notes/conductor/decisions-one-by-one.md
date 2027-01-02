# Conductor: decisions one by one

The person, 2026-12-30: "these things, its always feel double that we ask 2 places. double. can we redesign something? … conductor says x needs your decision etc and then user can go through it one by one etc?" Design: `.superagent/decisions-one-by-one/`; built pictures `.superagent/decisions-built/`.

- **One place.** Everything the person has to decide in a Conductor stands in ONE card above Main's message box (`DecisionCard.tsx`, `decision-card.css`): agents' permissions, keys, sign-ins, questions, and Main's own question. Rules, pure: `shared/decisions.ts` (what is open, order, the walk). Main makes the feed (`decisionsFor` in conductor-tools, IPC `conductor:decisions`), the window keeps the walk (`lib/decisions-store.ts`, one per project).
- **Order**: what an agent stands still for (keys, sign-ins, permissions), questions, then merges / releases / deletions (`goWord`); the longest waiting first. A new one NEVER replaces the card on screen: a key goes after the current one and the keys already there, anything else last ("1 new").
- **Nothing but the buttons answers.** Later, Previous, folding, the list and closing send nothing. An answer shows ~0.65 s, then the next. Answered elsewhere: the card stays, its buttons go, "Next".
- **The pause** (`lib/press-pause.ts`, `PAUSE_MS`): a card that took another's place takes no answer for 0.7 s; a press in that time, or one that began before it was over, is swallowed and starts it again. Keys and sign-ins: a pointer press only (`isPointerClick`), never the keyboard; main refuses a yes for them on `conductor:answer`.
- **A question that is over takes no answer** (security review, 2026-12-30): its card shows the words and no buttons, and the ledger refuses an answer that goes straight to an agent when the agent has asked something newer or was answered in words (`overtaken` in ask-ledger.ts), so a late "Yes" never reaches the next question. A send that failed opens it again with "Not sent" (`decisions.failed`). The pause starts anew when the card comes on screen and on every Decide.
- **Elsewhere only a pointer** (`DecisionPointer.tsx`): an agent's chat ("Waiting for your decision", Decide / Show), its card in the list (one line, Decide), an open ask block in a message (`useMovedAsk`). From an agent's own chat the card gets "Back to #208 …". An open request that is not in the feed is drawn where it was, so nothing can become unanswerable. A project without a Conductor keeps its cards in the chat. An agent's key box (`ask_for_key`) and hand-offs are done in its chat: the card leads there.
- **The Conductor's own requests are in the same line** (review, 2026-12-30: two answer places at once): every open prompt of an agent, not only its newest, and Main's own (`main: true`, `decisionFeed`'s `requestsOf`). Main's own key box, sign-in and hand-off are drawn INSIDE the card (`HandoffAsk`, `KeyCard inside`); its local card in the chat shows only for a request the feed never listed within 2 s (`useInCard`). Each is answered by its own route (`answerKeyUse`, `resolveGuardrailAsk`), never `conductor:answer`.
- **A window loaded anew gets what waits whole**: `guardrail:pending` (hooks.ts `openCards`), read-only, only to the trusted window: the original id, exact text and expiry. `withWaiting` (lib/guard-asks.ts) joins it with what came or ended meanwhile, so one settled during the load does not come back. A yes is never given from the feed's shortened preview: without the whole request the card says so and has no Allow.
- **A mark by hand answers nothing.** Later, Waiting, Not finished and Done take the place of "needs you" on the agent's card, but its open question stays in the decision card and on the phone (`decisionFeed` looks at what is open, never at the mark). An answer that was not clear is never taken as a pick and never asked a second time: the question still stands in the card.
- **The Live Activity counts this list** (`needsPerson`), never the marks, so it cannot say "finished" while a question stands in it. Only an agent the person put on Later stays out of the count.
- **Main does not repeat** an agent's ask block (prompt: `shared/conductor.ts`, `conductor-finish.ts`, `boss-gate.ts`); its "#322 needs you, let me look" lines are not drawn. The agent's own question pushes to the phone (phone-pushes.md). Each answer is one line in Main's chat ("✓ You: Allowed once · #214 …"; `noteAnswer`, `answered` in asks.ts).
- **iPhone and iPad**: "Waiting for you" goes through the same list (`DecisionWalk.swift`, `RequestSheet.swift`), opened from the line under the Conductor's title and from "Open to answer". Its guard against a tap on its way is `AnswerRest`, one for every step. A question's answer goes with `askAt` (`asks.answer`, deliver), so the Mac takes one answer only; an older Mac gets `conductor.send` as before. From a Mac at level 18 the phone gets the whole list (`conductor.get {decisions: 1}` → `{v: 1, open}`, `phoneFeed`; every request of an agent, Main's own, stable ids) and its cards (agents list, the agent's page, the split tile) are pointers (`AskPointer`, `oneByOne`). No list, or a version it does not know: one request per agent and today's cards. The chats themselves keep their own cards.
- Tests: `shared/decisions.test.ts`, `lib/press-pause.test.ts`, `main/companion/push-digest.test.ts`; real data `e2e/decisions-real.spec.ts` (COVE_PERF_DATA, DECISIONS_SHOTS, DECISIONS_PROJECT; the app on a clone: `e2e/decisions-app.ts`). iOS `DecisionWalkTests`, `DecisionsUITests` (`-decisions` alone is an older Mac, `-decisionFeed` one that sends the list, `-decisionLate`, `-decisionElsewhere`).

- A request the injection check held (`approval.guard`, or the window's `kind: 'guardrail'`) always says why
  (`GUARD_WHY`), Auto-allow on or off; `HeldNote` is only about Auto-allow.
- The pause starts again when a card's whole request comes after the card itself (`pauseFor`): a login's yes is
  never live at once after a slow reload.

- **Today answers nothing a Conductor's card answers** (2026-12-31; `shared/today-asks.ts`, `TodayAsks.tsx`). Whose
  chat a request is from comes from main (`today:chat-refs` → `conductor`), never from the list's poll; until main has
  said, there is no Allow. A Conductor's own request, and an agent's (one row each, "2 requests"), is a row with
  Decide: `decide(…, requestId)` opens exactly the request it names, also when that chat has a question open, and
  waits for the list when it is not loaded yet (`want` in decisions-store). Not in the list: the agent's own chat.
- Other chats are answered on Today with `GuardNote`, the command and the pause. The pause is keyed on where the
  rows stand (measured), so anything that moves an Allow starts it. Keys and saved logins: only Open, to their card.
- A held request shows its command from the start, on the card and on Today.
- A yes to a login (`guardrail:resolve`) and every `conductor:answer` count only from the app's own window
  (`trusted`); a No to a login counts from anywhere.
- Tests: `shared/today-asks.test.ts`, `main/answer-window.test.ts`, real data `e2e/today-one-place-real.spec.ts`.
- **Decide never lights another chat's card** (review, 2026-12-31). `lib/ended-asks.ts` holds what this window saw end
  (answered anywhere, run out). `decide` on a named request that is over shows that chat's own next, or returns false
  (Today stays and says so); one not in the list yet folds a card that was up and comes when the list has it. Today's
  rows drop an ended request at once (`liveAgents`), before the agents are read again. Tests `lib/decisions-store.test.ts`.
- A Today row names the permission before the question (`attentionLine`), as Decide opens it. Open on an archived chat
  loads its list first; an archived project comes back
  (ask main, never the tree: `parked` holds archived projects too, so the chat opened empty about every third time). A project's chip counts the Conductor's own request too.
- While a Decide waits for the list, a lone card of another chat does not open by itself (`want`, 10 s).
- A request with `card.once` (Inbox, before a mail goes) stands on Today whole, by its name, never folded, as on its own
  card. Open on a chat of no project goes to the Chats page. Tests `today-asks-inbox.test.ts`, `e2e/inbox.spec.ts`.

2026-12-31, after the review of 6bb9107f: every notice to the Conductor says an agent's question already stands in the
card (`IN_DECISION_CARD`, shared/decisions.ts; `shared/one-question.test.ts` refuses a text that has it relayed). A held
request shows all its commands, on the card, on Today and in the agent's chat (`CommandPreview open`). With text around
the key, "Runs in …" belongs to the end that must be seen (`data-key-end` on `.key-what`).

**The pause counts from the frame that shows the card (2027-01-02, "the first option moves 37 px").** Measured in every
frame: on screen no option moved 37 px. `offsetTop` is counted from `.dec-pane` while its slide (a transform) runs and
from `.dec` after it, 37 px higher up; `.dec-pane` is `position: relative` now, one reference all along. What does move
is the slide itself, 26 px sideways and 4 px up in 260 ms, inside the 700 ms pause. But the pause counted from the
card's making: in a window that hung 900 ms just then it was over 15 ms after the card was first seen, with the slide
still running. `usePressPause` starts it in the first frame, and until then no press counts.
Test: `e2e/decision-still-real.spec.ts` (COVE_PERF_DATA; every frame, the window hung 0, 500 and 900 ms).
