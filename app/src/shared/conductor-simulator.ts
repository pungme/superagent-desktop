import { holdWord, type SimHold } from './sim-handoff'

/** A real queue, not CPU load or the number of phone tickets. No spawn/ownership gate. */
export const SIMULATOR_LONG_LINE = 2

/** Live facts for one project's Main. "Join them" only for its own agents; being in line is not being finished. */
export function simulatorPlanLines(holds: readonly SimHold[]): string[] {
  return holds.flatMap((h) => {
    if (h.waiting.length < SIMULATOR_LONG_LINE) return []
    const own = h.ownWaiting ?? []
    return [
      `${holdWord(h, holds)} simulator queue: ${h.waiting.length} waiting; next is ${h.waiting[0]}. ` +
        (own.length >= SIMULATOR_LONG_LINE
          ? `${own.length} are yours (${own.join(', ')}): join those whose code is finished with conductor_join_simulator_tests. `
          : '') +
        'Until fewer than two wait, start at most one new feature needing this device; hold no other work.'
    ]
  })
}

/** A joined run whose results are not in yet: whom it owes them to. */
export function joinedRunLine(by: string, covers: readonly string[], state: string): string {
  return `Joined simulator test: ${by} tests for ${covers.join(', ')} (${state}); results not reported yet.`
}

/** The one message to the Conductor about a run whose agent stopped without a report. */
export function quietRunText(by: string, covers: readonly string[], minutes: number, stillRuns: boolean): string {
  return (
    `[Superagent] The joined simulator test of ${by} is not reported: its agent ${stillRuns ? `ended its turn ${minutes} minutes ago, and a background task of it still runs` : `did nothing for ${minutes} minutes`}. ${covers.join(', ')} wait for the result. ` +
    'Read its last words (or ask it), then end the run with conductor_join_simulator_tests, that coordinator and one of: ' +
    "end: 'reported' when there are results and you have told these agents; end: 'failed' when there are none, which puts them back in line at their old places. " +
    'Leave it open while it still works on the test.'
  )
}

/** In every Conductor's prompt, so it is short: the steps come with the tool's answer, when they are needed. */
export const SIMULATOR_TESTING_RULE =
  'Simulator tests: when a simulator queue line names two or more of your agents and their code is finished, test them in one joined run ' +
  '(conductor_join_simulator_tests, which says how). While two or more wait, start at most one new feature needing that device ' +
  '(the one exception to not holding back work); never hold other work. ' +
  'Tell the person who holds the simulator, what it does, who is next and what shares the run.'

export const JOIN_TOOL_TEXT =
  'Test several finished features in ONE simulator run: `coordinator` runs the checks of `covers` too. Superagent takes the covered agents out of the ' +
  "simulator's line and gives the coordinator the earliest of their places; nobody who was before them is passed, and a simulator in use is never taken. " +
  'Only for your own agents whose code is finished (implementation and its other checks), in the same repository, base, app target and simulator runtime; ' +
  'never a stopped or Later agent or one with an open question. Take the first of them in line as coordinator. The answer says what to brief it with. ' +
  "Later, with only `coordinator` and `end`: 'reported' once you have told the covered agents their results, 'failed' when it will not finish."

/** What Main does next, said once the line is changed. */
export const JOINED_RUN_STEPS =
  "Now brief the coordinator with each feature's agent, exact commit and checks. It joins those commits in a temporary local branch (never main), builds once, " +
  'runs the checks, leaves a feature that conflicts out for its own test, and removes the branch even after a failure. It reports pass, fail or blocked per feature: ' +
  'unrun is blocked, a commit changed since is untested, and no feature is blamed until the failure reproduces with it alone and not on the base. ' +
  'Tell the covered agents who tests for them, and later their result; one that was left out calls sim_boot again for its own test. ' +
  "Then call this tool again with end: 'reported'. If the coordinator is closed, stopped, cut off by a usage limit or gets no simulator before that, Superagent puts the " +
  "covered agents back in their old order and wakes each at its turn; if it dies in any other way, call with end: 'failed', which does the same. " +
  'This is no permission to merge, push or release (pushing iOS main starts TestFlight).'
