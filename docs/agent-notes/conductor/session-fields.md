# Correcting any datapoint of an agent (2026-12-27)

"can we make it generic like conductor should be able to change any datapoint in the agent session etc". Two tools for the
Conductor over ONE table of fields, instead of a tool per field:

- `conductor_session_fields`: every datapoint of the card with its value; what can be changed and what it takes; for the rest
  why not, and which operation does change it. `history: true` lists the changes made (old, new, reason, undone by).
- `conductor_update_session`: up to 12 changes at once, each with an optional `expect` (refused when the value is another one
  now), or `undo: <change number>`. One refusal beforehand = nothing is changed; an operation's own refusal comes per field.

**Can be changed:** title, summary, icon, state (with why and note), state_note, group, keep_going_until_done, auto_continue,
model, account, pinned, favorite. **Everything else is fixed with a reason** (`FIXED` in `main/session-fields.ts`).

Rules:
- A field goes through the operation that has the guards (`ops` in `registerConductorTools` holds every handler by name).
  Never write a column straight from a field that has a tool: the guard would have a way round.
- Facts are never editable: a review's verdict and history, git counts, build and test results, a running turn, an approval,
  permissions. `conductor_mark_session` itself refuses to mark a review (its outcome is saved as its state) and refuses words
  that read as an outcome (`reviewedLabel`), so there is no back door through the older tool either.
- What the person set is theirs (a title they gave, a state they marked, auto_continue switched off): only their own ORDER for
  exactly this agent, field and value lifts it (`askedFor`, shared/person-intent.ts), verbatim in `person_quote`, from their last
  30 minutes, and once. "275 is slow" had been enough at first, because a mention counted. Mentions, questions, conditions, reports of
  what somebody said and orders about another agent are none; what the grammar does not know is none either. Something they wrote about
  the agent, took back or set by hand afterwards comes first. For a title that is the time of their last rename (kv
  `agentTitle.byPersonAt:`): every place that takes the person's rename calls `markTitledByPerson` (shared/agent-title.ts: the
  window's `chat:update`, the phone's `chat.rename`, `app_rename_chat`); a new one has to as well. Redoing an undone change needs a new order. A group they made is
  never the Conductor's to rename or empty. `conductor_mark_session` does not take "mark #276 done" for another agent (`saidOfAnother`).
- An order counts only when nothing after it in the same message may take it back ("rename #275 to Sums. Actually leave it as
  it is.", #675's review): `stands` lets only thanks, words about another agent and other orders follow; anything else is asked
  again. The "done" confirmation refuses words that were taken back too (`tookBack`).
- Every write goes through a gate (`Gate`, `step` in main/session-fields.ts) that looks again right then: the expected value,
  closed, the person's own, and that nothing moved since the change was judged. An operation that waits before it writes (model:
  the list of models; account; favorite; their undo) takes the gate itself (`gateOf`, `viaLate`); one that writes at once is
  wrapped (`via`). A new `await` before the write in a wrapped operation needs `viaLate`. The record keeps the value read
  right after the write, never what somebody set later.
- "Untouched since" is counted, not compared: triggers on `chats` count every write to a field's columns in
  `session_field_sets` (`COUNTED`), whoever writes and the same value too; accounts count in their file (`accountSets`), groups
  in `changeGroups`. So a value set away and back by hand refuses a waiting change and an undo (#675). Raw SQL counts as well.
- A favorite's undo puts back the whole row (`FavoriteRow`): by hand or added by the sweep, since when, taken out by hand.
- In the chat: "Updated #275 …" only when it was, else "Not changed" with the reason (`routing-outcome.ts` has to know the tool).
- `state` follows a running turn and is refused meanwhile. A closed agent takes title, summary, icon, group, pinned and
  favorite; the fields that steer it want it reopened first.
- A new key on `ConductorSession` does not compile until `CARD_KEYS` says which field it belongs to.
- The record is the table `session_edits` (goes with the agent). Undo compares a snapshot, not only the value: a title with who
  gave it and when the person last renamed it (away and back by hand is not the same title), a state with the time of the agent's last message, so an old mark never comes back over a later turn. An undo is a
  change of its own and can be undone.

Not recorded: changes made with the older single tools or by the person's own click. Main and other projects are out of reach.
Undoing `keep_going_until_done` off → on starts a new run (count and clock from zero), as the switch does.
A change of model or account made through undo restarts the agent as the first one did.

Tests: `shared/person-intent.test.ts` (orders and what only looks like one), `main/session-fields.test.ts` (each field changed and put back; the ways round a guard), `main/title-by-hand.test.ts` (the three real rename handlers write the time). Real data, through the built
app: `e2e/session-fields-real.spec.ts` (COVE_PERF_DATA, FIELDS_SHOTS).
