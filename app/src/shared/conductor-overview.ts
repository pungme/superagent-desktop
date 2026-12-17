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
  /** Ready for the person to check (its side is finished). Absent on an older Mac. */
  ready?: number
  idle?: number
  done?: number
}

export type OverviewKind = 'ask' | 'busy' | 'later' | 'wait' | 'ready' | 'idle' | 'done'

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
  const waiting = Math.max(0, c.waiting ?? 0)
  const stopped = honest ? Math.max(0, c.idle ?? 0) : 0
  const done = Math.max(0, c.done ?? 0)
  const later = Math.max(0, c.later ?? 0)
  const ready = Math.max(0, c.ready ?? 0)
  const idle = honest ? 0 : Math.max(0, c.total - needs - working)
  const parts: OverviewPart[] = []
  if (needs)
    parts.push({ kind: 'ask', n: needs, label: `${needs} ${needs === 1 ? 'needs' : 'need'} you` })
  if (working) parts.push({ kind: 'busy', n: working, label: `${working} working` })
  if (later) parts.push({ kind: 'later', n: later, label: `${later} later` })
  if (waiting) parts.push({ kind: 'wait', n: waiting, label: `${waiting} waiting` })
  if (ready) parts.push({ kind: 'ready', n: ready, label: `${ready} to check` })
  if (idle) parts.push({ kind: 'idle', n: idle, label: `${idle} idle` })
  if (done) parts.push({ kind: 'done', n: done, label: `${done} done` })
  if (stopped) parts.push({ kind: 'idle', n: stopped, label: `${stopped} stopped` })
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

/** The one agent a project row names: who needs the person, else who is working. */
export interface OverviewLead {
  state: 'needs-you' | 'working'
  title: string
  ticket: number | null
  /** Its ticket key ("WD-299"), shown in place of #ticket (`agentRef`). */
  key?: string
}

/**
 * Picks the row's lead from the live agents: the most recently active one that needs the person,
 * else the most recently active working one; none when nothing asks or runs.
 */
export function pickLead(
  agents: { state: string; title: string; ticket: number | null; key?: string; updatedAt: number }[]
): OverviewLead | undefined {
  for (const state of ['needs-you', 'working'] as const) {
    const pick = agents
      .filter((a) => a.state === state)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0]
    if (pick)
      return {
        state,
        title: pick.title.trim() || 'Untitled',
        ticket: pick.ticket,
        ...(pick.key ? { key: pick.key } : {})
      }
  }
  return undefined
}

/**
 * The row's third line: the state only, never an agent's name or ticket (the icons under it name
 * them on hover). The loudest state first ("Needs you", "2 need you", "Working", "3 working"),
 * then the rest of the counts ("Needs you · 1 working"), which the row shows only as far as there is room.
 */
export function leadLine(c: OverviewCounts): {
  kind: 'ask' | 'busy' | 'counts'
  parts: string[]
} {
  const parts = overviewParts(c)
  const first = parts[0]
  if (!first) return { kind: 'counts', parts: ['No agents'] }
  // One alone reads as the state itself ("Needs you", "Working"); after another, as a count.
  const bare =
    first.n === 1 && first.kind === 'ask'
      ? 'Needs you'
      : first.n === 1 && first.kind === 'busy'
        ? 'Working'
        : first.label
  const words = [bare, ...parts.slice(1).map((p) => p.label)]
  const kind = first.kind === 'ask' ? 'ask' : first.kind === 'busy' ? 'busy' : 'counts'
  return { kind, parts: words }
}

/** One agent as a small rectangle in its project's sidebar row. */
export interface OverviewAgent {
  chatId: string
  title: string
  ticket: number | null
  /** Its ticket key ("WD-299"), shown in place of #ticket (`agentRef`). */
  key?: string
  /** The agent's state (shared/conductor-state.ts): needs-you, working, later, waiting, idle, done. */
  state: string
  /** Its topic icon key (AgentTopic: bug, design, release…), the same one its card shows. */
  icon?: string
}

const STRIP_ORDER = ['needs-you', 'ready', 'working', 'later', 'waiting', 'done', 'idle']
/** At most this many agents travel with each project's overview. */
export const STRIP_MAX = 24

/**
 * The row's agents in the list's order (needs you, ready to check, working, later, waiting, done), the most
 * recently active first within a state, capped at STRIP_MAX.
 */
export function stripAgents(agents: (OverviewAgent & { updatedAt: number })[]): OverviewAgent[] {
  const rank = (s: string): number => {
    const i = STRIP_ORDER.indexOf(s)
    return i < 0 ? STRIP_ORDER.length : i
  }
  return [...agents]
    .sort((a, b) => rank(a.state) - rank(b.state) || b.updatedAt - a.updatedAt)
    .slice(0, STRIP_MAX)
    .map(({ chatId, title, ticket, key, state, icon }) => ({
      chatId,
      title,
      ticket,
      ...(key ? { key } : {}),
      state,
      ...(icon ? { icon } : {})
    }))
}

/** The rectangle's look for a state (classes in main.css). */
export function stripKind(state: string): OverviewKind {
  if (state === 'needs-you') return 'ask'
  if (state === 'working') return 'busy'
  if (state === 'later') return 'later'
  if (state === 'waiting') return 'wait'
  if (state === 'ready') return 'ready'
  if (state === 'done') return 'done'
  return 'idle'
}

/** "Needs you", "Working", "Waiting"… for a rectangle's hover. */
export function stripStateWord(state: string): string {
  if (state === 'needs-you') return 'Needs you'
  if (state === 'ready') return 'Ready to check'
  if (state === 'idle') return 'Stopped'
  return state ? state[0].toUpperCase() + state.slice(1) : ''
}

/**
 * How many agent cards fit `width` px: each `cell` wide, the next starting `step` px after it
 * (less than `cell` when they overlap), at most `max`, leaving `plus` px for "+N" (which starts
 * `step` after the last card) when not every agent shows. At least one when there is any agent.
 */
export function stripFit(
  count: number,
  width: number,
  o: { cell: number; step: number; plus: number; max: number }
): number {
  if (count <= 0) return 0
  const span = (n: number): number => o.cell + (n - 1) * o.step
  if (count <= o.max && span(count) <= width) return count
  // n cards and then "+N", which starts one step after the last card.
  const withPlus = (n: number): number => Math.max(span(n), n * o.step + o.plus)
  let n = Math.min(o.max, count - 1)
  while (n > 1 && withPlus(n) > width) n--
  return Math.max(1, n)
}
