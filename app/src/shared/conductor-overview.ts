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

/** The one agent a project row names: who needs the person, else who is working. */
export interface OverviewLead {
  state: 'needs-you' | 'working'
  title: string
  ticket: number | null
}

/**
 * Picks the row's lead from the live agents: the most recently active one that needs the person,
 * else the most recently active working one; none when nothing asks or runs.
 */
export function pickLead(
  agents: { state: string; title: string; ticket: number | null; updatedAt: number }[]
): OverviewLead | undefined {
  for (const state of ['needs-you', 'working'] as const) {
    const pick = agents
      .filter((a) => a.state === state)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0]
    if (pick) return { state, title: pick.title.trim() || 'Untitled', ticket: pick.ticket }
  }
  return undefined
}

/**
 * The row's third line: what the person should know first. "Needs you" + the asking agent, else
 * "Working on" + the running one (with "+N" when more run), else the counts in words.
 */
export function leadLine(
  c: OverviewCounts,
  lead: OverviewLead | undefined
): { kind: 'ask' | 'busy' | 'counts'; label: string; title: string; more: number } {
  if (lead?.state === 'needs-you' && c.needsYou > 0)
    return {
      kind: 'ask',
      label: c.needsYou === 1 ? 'Needs you' : `${c.needsYou} need you`,
      title: lead.title,
      more: 0
    }
  if (lead?.state === 'working' && c.working > 0)
    return { kind: 'busy', label: 'Working on', title: lead.title, more: c.working - 1 }
  const words = overviewParts(c).map((p) => p.label)
  return { kind: 'counts', label: words.join(' · ') || 'No agents', title: '', more: 0 }
}

/** One agent as a small rectangle in its project's sidebar row. */
export interface OverviewAgent {
  chatId: string
  title: string
  ticket: number | null
  /** The agent's state (shared/conductor-state.ts): needs-you, working, later, waiting, idle, done. */
  state: string
  /** Its topic icon key (AgentTopic: bug, design, release…), the same one its card shows. */
  icon?: string
}

const STRIP_ORDER = ['needs-you', 'working', 'later', 'waiting', 'idle', 'done']
/** At most this many agents travel with each project's overview. */
export const STRIP_MAX = 24

/**
 * The row's agents in the list's order (needs you, working, later, waiting, done), the most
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
    .map(({ chatId, title, ticket, state, icon }) => ({
      chatId,
      title,
      ticket,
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
  if (state === 'done') return 'done'
  return 'idle'
}

/** "Needs you", "Working", "Waiting"… for a rectangle's hover. */
export function stripStateWord(state: string): string {
  if (state === 'needs-you') return 'Needs you'
  return state ? state[0].toUpperCase() + state.slice(1) : ''
}

/** How many agents a project's card names before "+N more". */
export const ROW_LINES = 3

/**
 * What a project's card says about its agents, as text: up to `ROW_LINES` lines, one per agent
 * (needs you first, then working, then waiting; Later after them), the rest as "+N more", and the
 * Done ones only counted. `all` is every agent that is not done (what "+N more" expands to).
 */
export function rowLines(
  agents: OverviewAgent[],
  counts: { total: number; done?: number }
): { shown: OverviewAgent[]; all: OverviewAgent[]; more: number; rest: number; done: number } {
  const rank = (st: string): number =>
    st === 'needs-you' ? 0 : st === 'working' ? 1 : st === 'later' ? 3 : 2
  const all = agents
    .filter((a) => a.state !== 'done')
    .map((a, i) => [a, i] as const)
    .sort((x, y) => rank(x[0].state) - rank(y[0].state) || x[1] - y[1])
    .map(([a]) => a)
  const done = counts.done ?? Math.max(0, counts.total - all.length)
  // The agents the overview carries are capped; the counts are not.
  const alive = Math.max(all.length, counts.total - done)
  return {
    shown: all.slice(0, ROW_LINES),
    all,
    more: Math.max(0, alive - ROW_LINES),
    // Alive agents the overview did not carry (it holds at most STRIP_MAX): only the Conductor lists them.
    rest: alive - all.length,
    done
  }
}
