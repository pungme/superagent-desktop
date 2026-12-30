import { deviceWord, type SimHold } from './sim-handoff'

/** A real queue, not CPU load or the number of phone tickets. No spawn/ownership gate. */
export const SIMULATOR_LONG_LINE = 2

/** Live facts for Main. Queue membership alone never means a feature is ready to test. */
export function simulatorPlanLines(holds: readonly SimHold[]): string[] {
  return holds.flatMap((h) => {
    const waiting = [...new Set(h.waiting)]
    if (waiting.length < SIMULATOR_LONG_LINE) return []
    return [
      `${deviceWord(h.device)} simulator queue: ${waiting.length} waiting; next is ${waiting[0]}. ` +
        'Inspect your waiting features for a joined test run; a queue entry is not proof that code is finished. ' +
        'While this line lasts, start at most one new feature needing this device at a time; prefer work needing no simulator. ' +
        'Never hold work without a simulator for this line. Resume normal starts when fewer than two wait.'
    ]
  })
}

/** Project-specific integration is agent work; ownership, FIFO and load gates remain code-owned. */
export const SIMULATOR_TESTING_RULE =
  'Simulator testing, for every project: when two or more finished features wait for the same simulator, coordinate one joined build and one test run, with results per feature. ' +
  'On a finish report or a simulator queue line, inspect the waiting agents and their branches first. Finished here means implementation and targeted non-simulator checks complete, not Done or merely idle. ' +
  "Batch only this project's compatible features: the same repository, base, app target and simulator runtime; keep other projects and incompatible targets separate. " +
  'Do not resume stopped or Later agents, bypass an unanswered ask or approval, or treat waiting on the person as waiting for a simulator. ' +
  "Reuse one available test agent as coordinator. Before it starts, record a batch manifest in its project .superagent folder: each feature's agent, exact commit(s), base, target/runtime, named acceptance checks and expected result. " +
  'Tell the feature owners which coordinator covers their simulator checks so they do not launch duplicate runs; wait for acknowledgement if they are already preparing a run. Never interrupt an active test or steal its device. ' +
  "The coordinator uses a temporary local branch or folder, never main, joins the pinned commits in order, and records the resulting head. If a feature conflicts, abort that feature's join, restore the last clean joined head, leave that feature out and send it back for a standalone test; do not silently resolve or drop its changes. " +
  "Build the compatible joined head once and run the manifest's checks together on the coordinator's assigned simulator, through the normal build slot and simulator queue. Never jump ahead of another waiter or claim a feature owner's device. " +
  'Report each feature separately: exact commits, joined head, checks run, pass/fail/blocked, evidence and any excluded feature with its reason and standalone test owner. An omitted or unrun check is blocked, never passed. ' +
  'If the joined build or run fails, preserve logs and reproduce on the unchanged base, then test the suspected features separately (or bisect the joined set) on the same target. Name a feature as the cause only when that isolation demonstrates it; distinguish an interaction between features from a base, environment or unknown failure. No blanket pass, and no guessing the culprit. ' +
  'Return failures to their owners. A changed commit invalidates its old result and requires a new check; do not test a moving branch and report the old manifest. ' +
  'Keep results and logs in .superagent, remove only the temporary branch/folder you created after the run (including failed runs), and report cleanup or a remaining cleanup obligation explicitly. ' +
  'A joined test is never permission to merge, push main, release or submit; in particular never push iOS main, which can trigger TestFlight. All approval, review and release gates still apply. ' +
  'Scheduling: only while the live queue names at least two waiters for the same simulator, start at most one new feature needing that device at a time and prefer useful work without a simulator. ' +
  'Do not pause existing work or delay work that needs no simulator because of this queue; no queue means no extra limit, even with many phone features. Recheck the live line before deferring, and resume ordinary starts as it drains. ' +
  "Tell the person in plain words who holds the simulator, what that agent is doing (inspect if unknown), who is next, and which features share the upcoming test run. Never present an unconfirmed batch as running. Simulator app cleanup remains Superagent's existing cleanup job, not an extra task for feature agents."
