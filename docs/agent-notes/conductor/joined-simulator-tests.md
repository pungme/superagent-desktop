# Joined simulator tests and queue-aware planning

2026-12-30, "if u agree we should implement this conductor behavior": finished features that wait for one simulator
are tested in one run, fewer new simulator features start while the line is long, and the person reads who holds it.
Files: `shared/conductor-simulator.ts` (words), `shared/sim-line.ts` (`cover`), `shared/sim-handoff.ts` (`holdsFor`),
`main/sim-handoff.ts` (`joinTests`, `judgeRuns`), `main/sim-joined.ts`, `main/conductor-tools.ts` (`conductor_join_simulator_tests`, `simWhose`).

**In code**
- The queue line is written per project. `simHolds` gives chat ids; `holdsFor` names this project's agents, and calls
  everybody else "another project's agent" (ticket numbers start at #101 in every project). "Join them" shows only when two
  or more waiters are its own; the short "start at most one new feature" part shows to every project while two wait.
- `conductor_join_simulator_tests`: the covered agents leave the line of that device and the coordinator takes the earliest
  of their places. Whoever was before that place stays before it; `find` only knows this project's agents. A device that is
  worked or tested on is never taken; one that was only just given to a covered agent, unused, goes to the coordinator.
  An open sim_boot call of a covered agent ends with who tests for it; asking again puts it at the end of the line.
- Whom it tests for is a list of its own (`main/sim-joined.ts`, kv `sim.joined`), apart from the line, until the Conductor
  calls the tool with `end: 'reported'` or the coordinator is Done after using the device. `judgeRuns` (every 5 s) ends a
  run without results when the coordinator is closed or gone, stopped, cut off by a usage limit or an app restart and not
  going on within two minutes (`CUT_MS`), when its boot failed, or when it let the device go unused. Then the covered
  agents have their old places back; each is woken at its turn and told why. Not one that is closed or done, nor one that
  asked for or had the device itself meanwhile.
- A run has begun when the device is on, is the coordinator's and was used since it was given (`noteBooted`, the one place
  that says so). While the device is **off**, a build, a script or a device listing is no beginning: the boot may still fail.
  A device left **on** for the next agent counts as begun with the first of those, since "used" cannot tell a build from a
  test. A build that fails then does not put the covered agents back by itself: the Conductor is asked after 15 minutes. A
  coordinator marked Done after only that build ends the run as tested, and one cut off by a limit loses its own place. Joining more agents makes it "not begun" again,
  unless the coordinator uses the device at that moment.
- A device that is off goes to the next in line while the coordinator builds. The run is not judged then, but when its
  turn is over and no background build of its own runs (`goesOn`); asking again gives it the place it had (`JoinedRun.place`), begun or not.
- A coordinator that began and then does nothing for 15 minutes without a report (`QUIET_MS`): its Conductor gets one
  message with both ways to end the run (`askAboutQuietRun`), and another only when the coordinator worked again meanwhile.
  With a background task of its own still running (a dev server and a monitor count too), begun or not: after 45 minutes
  (`QUIET_LONG_MS`). Nobody goes back by code, since the results may exist.
- Cut off before it began, the coordinator keeps its own place (`own`). A returned agent keeps its old order, and the six
  hours of the line count from its return (`InLine.back`).
- **Known gap:** the 5 s look can fall between the end of a background build and the turn that follows it. A run that has
  not begun then ends as "never got the device": the covered agents are back in line and the same checks run twice. An
  older `idleSince` does not close it, since that counts from the end of the turn, not of the build.
- The first use of a device that was just given is written down at once (`simulatorUnused`, `touchSimulator`), and a script
  still running after the woken turn keeps the device, for at most five minutes.
- A woken agent whose turn ended without using the device loses it about 15 to 20 s after it was told (was 5 minutes):
  `Promised.ended`, looked at in `pumpOnce`. One a command uses, or whose turn runs, keeps it.

**Words only** (the Conductor or the coordinator may fail to do them): whether features are really finished and compatible,
the temporary branch and its removal, never main, leaving a conflicting feature out, finding which feature broke the run,
results per feature, telling the owners, and starting fewer phone features while the line is long.

The rule in the prompt is short on purpose: `conductor-prompt-size.test.ts` caps the whole prompt at 49,000 characters. The
steps (`JOINED_RUN_STEPS`) come with the tool's answer, when they are needed.

#794 (`simulator-leftover-apps.md`) owns removing leftover apps and also changes the hand-off (`afterRelease`).
When the two merge, its `simWants` needs one more line that lists `runs` (its note has it); `sim-app-joined.test.ts` fails until then.

Tests: `shared/conductor-simulator.test.ts` (two projects in one line), `main/sim-line-flow.test.ts` (covered agents, woken
with nothing to do, a coordinator that is closed, stopped, cut off, cannot boot or is restarted), `main/simulator.test.ts`
(first use), `e2e/conductor-simulator-plan-real.spec.ts` (COVE_PERF_DATA, SIM_PLAN_SHOTS; a seeded reply, not a
model's decision). No live joined Xcode run has been done.
