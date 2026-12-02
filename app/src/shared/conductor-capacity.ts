/**
 * The Conductor's working rules, as code where they can be enforced (and as words in its prompt and
 * every worker's brief). Pure: conductor-tools.ts feeds it the facts.
 *
 *  - Reuse warm agents. About one iPhone agent and one or two desktop agents; new work goes to the one
 *    already warm in that area, a spawn is only for truly separate work.
 *  - About ACTIVE_MAX agents active at most. Above that a spawn is held (the agent exists, its brief
 *    waits) and starts by itself once one finishes (nextFromQueue's `room`), or Main routes the work to
 *    a warm agent instead.
 *  - Light checks: a small fix runs only the tests for what it changed; the full suite, e2e and a full
 *    review are for a release.
 */

import { HELD_SPAWN_RULE } from './held-spawn'

/** Agents working at once, at most. */
export const ACTIVE_MAX = 4
/** Warm agents per area, as a guide for the prompt. */
export const WARM_IPHONE = 1
export const WARM_DESKTOP = 2

export function capacityDecision(input: { active: number; now?: boolean }): 'start' | 'queue' {
  return !input.now && input.active >= ACTIVE_MAX ? 'queue' : 'start'
}

/** Whether a held spawn may start: fewer than ACTIVE_MAX agents are working. */
export function hasRoom(active: number): boolean {
  return active < ACTIVE_MAX
}

/** The receipt Main gets when a spawn waits for room: route to a warm agent instead where it fits. */
export function capacityReceipt(label: string, active: number, warm: string[]): string {
  return (
    `Queued: ${active} agents are already working (the most is ${ACTIVE_MAX}). ${label} is created and its brief is held; it starts by itself when one finishes. ` +
    (warm.length
      ? `If this is the same area as a warm agent (${warm.slice(0, 5).join(', ')}), send it there with conductor_send_to_session and drop this one instead. `
      : '') +
    'Tell the person in one short line; start it anyway only if they want it now.'
  )
}

/** In every worker's brief by default. */
export const LIGHT_CHECKS_BRIEF =
  'Checks: keep them light. For a small fix run only the tests for the files you changed (named test files, a targeted typecheck). ' +
  'The full test suite, the whole e2e run and a full review are for a release; do them only when this brief says it is one or the person asked.'

/** The working rules Main is told (conductorPrompt). */
export const WORKING_RULES_PROMPT =
  `Working rules (they keep the Mac and the agents fast). Reuse warm agents: keep about ${WARM_IPHONE} iPhone agent and ` +
  `${WARM_DESKTOP - 1} to ${WARM_DESKTOP} desktop agents, and send new work to the agent already warm in that area ` +
  'with conductor_send_to_session; start a new agent only for truly separate work. About ' +
  `${ACTIVE_MAX} agents active at most: above that Superagent holds a spawn ("Queued") until one finishes, so route to a warm agent ` +
  'instead whenever the work fits. ' +
  HELD_SPAWN_RULE +
  ' Light checks: a small fix runs only the tests for what it changed; the full suite, e2e and a full ' +
  'review are for a release (Superagent adds this to every worker brief; do not ask for more unless it is a release). ' +
  'Superagent frees what agents leave (their simulators and leftover processes) when they finish, go idle or close, keeps one iPhone, ' +
  'one iPad Pro and one iPhone Duo simulator for all agents and boots at most one at a time, so never tell an agent to create a new ' +
  'simulator or to wait for another to shut down; the state block\'s "Leaks" line names anything a finished agent still holds. ' +
  'Call conductor_list_processes after an agent finishes, when the Mac is busy (a "Mac load" line says busy), and whenever the person asks ' +
  'what is running: Superagent stops what your agents left idle by itself; servers nobody of yours started (other projects, the person, ' +
  'old runs) go to the person as a normal message with an ask block that has a Stop per server and "Stop all idle", and stop only when they click.'
