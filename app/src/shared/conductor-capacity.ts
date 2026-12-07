/**
 * The Conductor's working rules, as code where they can be enforced (and as words in its prompt and
 * every worker's brief). Pure: conductor-tools.ts feeds it the facts.
 *
 *  - Reuse warm agents. About one iPhone agent and one or two desktop agents; new work goes to the one
 *    already warm in that area, a spawn is only for truly separate work.
 *  - No fixed cap on working agents (it was 4 until 2026-12-02, "why limit to 4 agents?"). An agent
 *    starts freely while the Mac has room; a spawn is held (the agent exists, its brief waits) only when
 *    the Mac is really busy, short of memory, or the person's ceiling is reached (load-policy.ts
 *    `agentRoom`, Settings → "Most agents working at once"), and starts by itself once that clears
 *    (nextFromQueue's `room`), or Main routes the work to a warm agent instead.
 *  - Light checks: a small fix runs only the tests for what it changed; the full suite, e2e and a full
 *    review are for a release.
 */

import { HELD_SPAWN_RULE } from './held-spawn'
import { AGENT_LIMITS, type RoomKind } from './load-policy'

/** Warm agents per area, as a guide for the prompt. */
export const WARM_IPHONE = 1
export const WARM_DESKTOP = 2

/** A start or send while this many agents work, under the person's ceiling (null: no limit; default 12). */
export function capacityDecision(input: {
  active: number
  now?: boolean
  ceiling?: number | null
}): 'start' | 'queue' {
  const c = input.ceiling === undefined ? AGENT_LIMITS.ceilingDefault : input.ceiling
  return !input.now && c != null && input.active >= c ? 'queue' : 'start'
}

/** Whether a held spawn may start for the ceiling alone: fewer agents work than it allows. */
export function hasRoom(active: number, ceiling: number | null = AGENT_LIMITS.ceilingDefault): boolean {
  return ceiling == null || active < ceiling
}

/**
 * The receipt Main gets when a spawn waits: the real reason (`why`, from agentRoom: "Mac busy: load 23 on
 * 18 cores"), what ends the wait, and where warm agents could take the work instead.
 */
export function capacityReceipt(label: string, why: string, warm: string[], kind: RoomKind = 'busy'): string {
  const ends =
    kind === 'ceiling'
      ? 'it starts by itself when one finishes'
      : kind === 'memory'
        ? 'it starts by itself when memory frees up'
        : 'it starts by itself when the load drops'
  return (
    `Queued: ${why}. ${label} is created and its brief is held; ${ends}. ` +
    (warm.length
      ? `If this is the same ticket or a follow-up of one of these agents' work (${warm.slice(0, 5).join(', ')}), send it to that agent with conductor_send_to_session and close this one, which has not started; a different topic, even in the same area, stays queued here. `
      : '') +
    'Tell the person in one short line, with that reason; start it anyway only if they want it now.'
  )
}

/** In every worker's brief by default. */
export const LIGHT_CHECKS_BRIEF =
  'Checks: keep them light. For a small fix run only the tests for the files you changed (named test files, a targeted typecheck). ' +
  'The full test suite, the whole e2e run and a full review are for a release; do them only when this brief says it is one or the person asked.'

/** The working rules Main is told (conductorPrompt). */
export const WORKING_RULES_PROMPT =
  'Working rules (they keep the Mac and the agents fast). Reuse the agent that owns the work: a follow-up, a correction or more of ' +
  'the same ticket or feature goes to it with conductor_send_to_session, warm or finished; a genuinely different topic gets its own ' +
  'agent. There is no fixed number of agents: while the Mac has ' +
  'room they all start at once. Superagent holds a spawn ("Queued") only when the Mac is really busy (the load), low on memory, or the ' +
  'person\'s ceiling ("Most agents working at once" in Settings) is reached, and starts it by itself when that clears; its receipt says ' +
  'which, with the numbers. Pass that reason on to the person as it is and never say a fixed number of agents is the limit; when the ' +
  'held work is a follow-up of an agent that already has it, send it there instead. ' +
  HELD_SPAWN_RULE +
  ' Light checks: a small fix runs only the tests for what it changed; the full suite, e2e and a full ' +
  'review are for a release (Superagent adds this to every worker brief; do not ask for more unless it is a release). ' +
  'Superagent frees what agents leave (their simulators and leftover processes) when they finish, go idle or close, keeps one iPhone, ' +
  'one iPad Pro and one iPhone Duo simulator for all agents and boots at most one at a time, so never tell an agent to create a new ' +
  'simulator or to wait for another to shut down; the state block\'s "Leaks" line names anything a finished agent still holds. ' +
  'Call conductor_list_processes after an agent finishes, when the Mac is busy (a "Mac load" line says busy), and whenever the person asks ' +
  'what is running: Superagent stops what your agents left idle by itself; servers nobody of yours started (other projects, the person, ' +
  'old runs) go to the person as a normal message with an ask block that has a Stop per server and "Stop all idle", and stop only when they click.'
