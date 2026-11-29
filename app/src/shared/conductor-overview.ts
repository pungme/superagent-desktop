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
}

export type OverviewKind = 'ask' | 'busy' | 'idle'

export interface OverviewPart {
  kind: OverviewKind
  n: number
  /** "2 need you", "1 needs you", "9 working", "3 idle". */
  label: string
}

/** Loudest first: what needs the person, then what is moving, then what is resting. */
export function overviewParts(c: OverviewCounts): OverviewPart[] {
  const needs = Math.max(0, c.needsYou)
  const working = Math.max(0, c.working)
  const idle = Math.max(0, c.total - needs - working)
  const parts: OverviewPart[] = []
  if (needs)
    parts.push({ kind: 'ask', n: needs, label: `${needs} ${needs === 1 ? 'needs' : 'need'} you` })
  if (working) parts.push({ kind: 'busy', n: working, label: `${working} working` })
  if (idle) parts.push({ kind: 'idle', n: idle, label: `${idle} idle` })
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
