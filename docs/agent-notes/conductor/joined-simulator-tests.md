# Joined simulator tests and queue-aware planning

2026-12-30, "if u agree we should implement this conductor behavior": finished features that wait for one simulator
are tested in one run, fewer new simulator features start while the line is long, and the person reads who holds it.
Files: `shared/conductor-simulator.ts` (words), `shared/sim-line.ts` (`cover`), `shared/sim-handoff.ts` (`holdsFor`),
`main/sim-handoff.ts` (`joinTests`), `main/conductor-tools.ts` (`conductor_join_simulator_tests`, `simWhose`).

**In code**
- The queue line is written per project. `simHolds` gives chat ids; `holdsFor` names this project's agents, and calls
  everybody else "another project's agent" (ticket numbers start at #101 in every project). "Join them" shows only when two
  or more waiters are its own; the short "start at most one new feature" part shows to every project while two wait.
- `conductor_join_simulator_tests`: the covered agents leave the line of that device and the coordinator takes the earliest
  of their places. Whoever was before that place stays before it; `find` only knows this project's agents. A device that is
  worked or tested on is never taken; one that was only just given to a covered agent, unused, goes to the coordinator.
  An open sim_boot call of a covered agent ends with who tests for it; asking again puts it at the end of the line.
- The coordinator is closed, or its turn ends without using the device: the covered agents have their places back
  (`InLine.covers`, kept over a restart with the line, then `Promised.covers`).
- A woken agent whose turn ended without using the device loses it about 15 to 20 s after it was told (was 5 minutes):
  `Promised.ended`, looked at in `pumpOnce`. One a command uses, or whose turn runs, keeps it.

**Words only** (the Conductor or the coordinator may fail to do them): whether features are really finished and compatible,
the temporary branch and its removal, never main, leaving a conflicting feature out, finding which feature broke the run,
results per feature, telling the owners, and starting fewer phone features while the line is long.

The rule in the prompt is short on purpose: `conductor-prompt-size.test.ts` caps the whole prompt at 49,000 characters. The
steps (`JOINED_RUN_STEPS`) come with the tool's answer, when they are needed.

#794 (`simulator-leftover-apps.md`) owns removing leftover apps and also changes the hand-off (`afterRelease`).

Tests: `shared/conductor-simulator.test.ts` (two projects in one line), `main/sim-line-flow.test.ts` (covered agents, woken
with nothing to do), `e2e/conductor-simulator-plan-real.spec.ts` (COVE_PERF_DATA, SIM_PLAN_SHOTS; a seeded reply, not a
model's decision). No live joined Xcode run has been done.
