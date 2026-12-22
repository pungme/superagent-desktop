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
  own silent retry is dropped. A message still folding goes along when a new one takes over; a plain Stop takes it back.
  A stop from the phone or the dot tells the window showing the chat (reason `stopped`).
- `EasyChat.tsx`: `cutIdRef` + `fromCutRun`: nothing the cut run still says is an error or worth a retry.

Tests: `main/model-recovery.test.ts`, `main/agent-interrupt.test.ts` (counts processes and deliveries, three backends),
`e2e/interrupt-one-process.spec.ts` (built app, stand-in claude; COVE_PERF_DATA for a real Conductor, INT_SHOTS).
