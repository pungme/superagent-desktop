/**
 * A project's Conductor counts as the sidebar row (and later the phone) shows them: needs you,
 * working, idle, each only when it is not zero, plus the total. Built from the overview counts
 * (`conductor:overview`), so every surface reads the same numbers.
 */
export interface OverviewCounts {
  total: number
  needsYou: number
  working: number
  reviewing?: number
  needsFixes?: number
  /** The honest states (shared/conductor-state.ts); absent from an older Mac, then the rest is idle. */
  waiting?: number
  /** Set aside by hand (Later). Absent on an older Mac. */
  later?: number
  idle?: number
  done?: number
}

export type OverviewKind = 'ask' | 'busy' | 'later' | 'wait' | 'idle' | 'done'

export interface OverviewPart {
  kind: OverviewKind
  n: number
  /** "2 need you", "1 needs you", "9 working", "1 waiting", "3 idle", "4 done". */
  label: string
}

/**
 * Loudest first: what needs the person, then what is moving, what waits on something outside,
 * what stopped, and what is finished. The same states as the Conductor's list.
 */
export function overviewParts(c: OverviewCounts): OverviewPart[] {
  const needs = Math.max(0, c.needsYou)
  const working = Math.max(0, c.working)
  // A Mac with the honest states counts stopped-but-unfinished agents as waiting; an older one sends
  // only needs you and working, and the rest is shown as idle, as before.
  const honest = c.waiting !== undefined || c.done !== undefined
  const waiting = Math.max(0, (c.waiting ?? 0) + (honest ? (c.idle ?? 0) : 0))
  const done = Math.max(0, c.done ?? 0)
  const later = Math.max(0, c.later ?? 0)
  const idle = honest ? 0 : Math.max(0, c.total - needs - working)
  const parts: OverviewPart[] = []
  if (needs)
    parts.push({ kind: 'ask', n: needs, label: `${needs} ${needs === 1 ? 'needs' : 'need'} you` })
  if (working) parts.push({ kind: 'busy', n: working, label: `${working} working` })
  if (later) parts.push({ kind: 'later', n: later, label: `${later} later` })
  if (waiting) parts.push({ kind: 'wait', n: waiting, label: `${waiting} waiting` })
  if (idle) parts.push({ kind: 'idle', n: idle, label: `${idle} idle` })
  if (done) parts.push({ kind: 'done', n: done, label: `${done} done` })
  return parts
}

/** "5 agents", "1 agent". */
export function agentsLabel(n: number): string {
  return `${n} ${n === 1 ? 'agent' : 'agents'}`
}

/** The whole line in words, for a tooltip: "2 need you · 9 working · 3 idle · 14 agents". */
export function overviewText(c: OverviewCounts): string {
  const words = overviewParts(c).map((p) => p.label)
  if (c.reviewing) words.push(`${c.reviewing} in review`)
  if (c.needsFixes) words.push(`${c.needsFixes} ${c.needsFixes === 1 ? 'needs' : 'need'} fixes`)
  words.push(agentsLabel(c.total))
  return words.join(' · ')
}
