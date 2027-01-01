# Conductor (experimental, 2.1.3-beta.47): Permission requests

(Since 2026-12-30 the strip is the decision card, and the cards and agents' chats only point to it: decisions-one-by-one.md. The words, buttons and keys below still hold there.)

- **Permission requests: one request, one look, everywhere** (2026-12-01). Agents' permission
  requests sit in a strip right above Main's message box (`ConductorEscalations.tsx`, own
  `approval-strip.css`), in the chat's layout so the transcript gives up the room and stays pinned
  to its newest message (it used to be pinned at the top, over the conversation). One line (agent
  name, key, #number, what it wants) with the amber careful tag outside the cut text, "Show command"
  opening the same two-line preview with Show all (`CommandPreview` in ApprovalAsk.tsx) upward;
  several waiting: the first shows, "+N more" lists them. The answer is `PermissionButtons.tsx`
  (`permission-buttons.css`) on the strip, the agent's card (slim and full) and a chat's own
  request card (`easy-guard`, a normal chat or the agent opened beside Main): **Deny left,
  Allow right** (2027-01-01, "allow should always be on the right"; it was Allow · Deny · Inspect), macOS's
  words, the same pills; the chat card has a quieter "Allow for this turn" before Allow.
  **The order of every card is `components/Answers.tsx`: no, wider yeses, plain yes last**, in the markup too, so Tab
  follows the screen; a new card uses it (`Answers.test.ts` scans every screen and fails when a no or a wider yes
  stands after a plain Allow; `e2e/allow-right.spec.ts` measures it, ALLOW_SHOTS). Native dialogs:
  `main/yes-no-dialog.ts` (macOS draws the FIRST button on the right, Windows the last; Return and Esc stay a no).
  An agent's own choices keep the order they were given in.
  Keys (`lib/approval-keys.ts` + `lib/use-permission-keys.ts`, hints on the buttons and in their
  tooltips): ⌘↩ Allow, ⌘⌫ Deny (Esc while the request has focus), ⌘I Inspect, ⌘⇧↑/↓ page; only ⌘
  chords; ⌘↩ approves even with text typed (2026-12-15, the text stays unsent), other chords give way to a field with text (⌘⌫ deletes); with nothing
  pending nothing listens. Picked against #216's sheet (⌥↑/↓ and ⌥⌘↑/↓ and ⌘⇧I are taken there).
  Where the keys do not reach the request right now the hints stay, faded (`keysLive`): removing
  them changed the buttons' width under the pointer and the first click into an opened agent
  missed. Answering any copy announces it (`lib/permission-answered.ts`) and every other copy
  (strip, card, the chat's card through the store) drops it in the same frame; main settles them
  all through `resolveGate`. Real data: `e2e/conductor-approval-strip-real.spec.ts` (COVE_PERF_DATA,
  APPROVAL_SHOTS, APPROVAL_LABEL, APPROVAL_BEFORE + COVE_APP_OUT for an old build).
