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
- What the person set is theirs (a title they gave, a state they marked, auto_continue switched off, a group they made): only
  with `person_quote`, verbatim from their last 30 minutes, no question, naming the agent or the value.
- `state` follows a running turn and is refused meanwhile. A closed agent takes title, summary, icon, group, pinned and
  favorite; the fields that steer it want it reopened first.
- A new key on `ConductorSession` does not compile until `CARD_KEYS` says which field it belongs to.
- The record is the table `session_edits` (goes with the agent). Undo compares a snapshot, not only the value: a title with who
  gave it, a state with the time of the agent's last message, so an old mark never comes back over a later turn. An undo is a
  change of its own and can be undone.

Not recorded: changes made with the older single tools or by the person's own click. Main and other projects are out of reach.
Undoing `keep_going_until_done` off → on starts a new run (count and clock from zero), as the switch does.
A change of model or account made through undo restarts the agent as the first one did.

Tests: `main/session-fields.test.ts` (each field changed and put back; the ways round a guard). Real data, through the built
app: `e2e/session-fields-real.spec.ts` (COVE_PERF_DATA, FIELDS_SHOTS).
