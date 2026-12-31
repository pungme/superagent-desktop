/**
 * A spawn held for the Mac's load or the agent cap is started IN PLACE, never by a second agent.
 *
 * MOFF 2026-12-02: #166 "2 Saturday tickets: Tobias Osthoff" was held ("Queued"); to start it the
 * Conductor spawned #167 with the brief "(Start the held brief for #166 now: same task as already
 * queued.)", sent #167 "Ignore the previous line. Here is your full task…" and closed #166. Four
 * receipts, a wasted number, and a stub as #167's task. Now such a spawn promotes #166 itself.
 */

import { withoutRole } from './conductor-roles'

/** A held agent as the spawn tool sees it. */
export interface HeldAgent {
  chatId: string
  ticket: number | null
  title: string
  /** Its held brief. */
  brief: string
}

/**
 * The number a brief points at when it only asks to start an already held agent: "Start the held
 * brief for #166 now", "start held #166", "(Start #166's queued brief now: same task…)". Null for a
 * real brief, even one that mentions #166 somewhere.
 */
export function startHeldRef(task: string): number | null {
  const t = task
    .trim()
    .replace(/^\(+|\)+$/g, '')
    .trim()
  // A stub is short; a real brief that names a held agent in passing is not one.
  if (t.length > 240) return null
  const m =
    /\bstart\b[^.\n]{0,40}?\b(?:held|queued|waiting)\b[^.\n]{0,40}?#(\d+)/i.exec(t) ??
    /\bstart\b[^.\n]{0,10}?#(\d+)\b[^.\n]{0,40}?\b(?:held|queued|waiting)\b/i.exec(t)
  return m ? Number(m[1]) : null
}

const norm = (s: string): string =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/** The task itself: without what Superagent puts in front of briefs (the role's method, the person's words). */
const taskOf = (brief: string): string =>
  norm(
    withoutRole(
      brief
        .replace(/^\s*PRIORITY CHANGE from the person:[^\n]*\n+/, '')
        .replace(/^\s*The person's own words \(verbatim\)[^\n]*\n(?:>[^\n]*(?:\n|$))+\s*/, '')
        .replace(/^\s*The person also wrote this turn;[^\n]*\n(?:>[^\n]*(?:\n|$))+\s*/, '')
    )
  )

/**
 * The same brief, give or take spacing, punctuation and a sentence added or dropped at the end.
 * Compared as a whole: the first 200 characters are the role's method in every builder's brief, so on
 * 2026-12-25 four different jobs were taken for the held #661 and lost.
 */
export function sameBrief(a: string, b: string): boolean {
  const x = taskOf(a)
  const y = taskOf(b)
  if (!x || !y) return false
  if (x === y) return true
  const [short, long] = x.length <= y.length ? [x, y] : [y, x]
  if (short.length < 80) return false
  let same = 0
  while (same < short.length && short[same] === long[same]) same++
  return same >= long.length * 0.7
}

export type HeldMatch =
  | { kind: 'held'; agent: HeldAgent; stub: boolean }
  /** The stub names an agent that is not held (started already, or no such number). */
  | { kind: 'not-held'; ticket: number }

/**
 * Which held agent a new spawn really is: the one its stub brief names, else one with the same
 * title or the same brief. Null: a genuinely new agent. `newTopic` (the Conductor says it is a
 * different job) makes a new one even under the same title; only the very same task stays one agent.
 */
export function matchHeld(
  spawn: { task: string; title: string; newTopic?: string },
  held: HeldAgent[]
): HeldMatch | null {
  const ref = startHeldRef(spawn.task)
  if (ref != null) {
    const agent = held.find((h) => h.ticket === ref)
    return agent ? { kind: 'held', agent, stub: true } : { kind: 'not-held', ticket: ref }
  }
  const title = norm(spawn.title)
  const byTitle = title && !spawn.newTopic?.trim() ? held.find((h) => norm(h.title) === title) : undefined
  const agent = byTitle ?? held.find((h) => sameBrief(h.brief, spawn.task))
  return agent ? { kind: 'held', agent, stub: false } : null
}

/** How to start a held agent anyway: in every "Queued" answer, so Main never spawns a twin. */
export function startHeldHint(ref: string): string {
  return (
    `To start it anyway, call conductor_start_held with ${ref} (or conductor_spawn_session again with the same title and now: true: it starts this agent, not a new one). ` +
    'Never spawn a second agent to unblock a held one, and never do its work yourself.'
  )
}

/** The rule in Main's prompt. */
export const HELD_SPAWN_RULE =
  'A held agent ("Queued: …") is started with conductor_start_held (or the same spawn with now: true), only when the person wants it now. ' +
  'Never spawn a duplicate, re-send its brief, close it or do its work yourself to get round the queue.'

/**
 * A stub brief like "(Start the held brief for #166 now…)" says nothing about the work: a receipt
 * or card shows the agent's real brief, or nothing, never this.
 */
export const isStubBrief = (task: string): boolean => startHeldRef(task) != null
