/**
 * ⌘K's view of the Conductors (2026-12-02, the person: "cmd k should also show conductor and agent.
 * it should look a bit different" … "like support conductor natively please"). Main sends every
 * project's Conductor with all its agents, closed ones too (`conductor:directory`, no git); the
 * palette ranks them here. Pure, so the ranking is tested without a window.
 */
import { agentMatch, agentRef, type AgentTopic } from './conductor'
import type { AgentState } from './conductor-state'

export interface PaletteAgent {
  chatId: string
  title: string
  ticket: number | null
  /** Its ticket key ("WD-79"), when it has one. */
  key?: string
  state: AgentState
  /** A few words on why ("build slot"), as the card's pill says it. */
  why?: string
  icon: AgentTopic
  updatedAt: number
}

export interface PaletteConductor {
  workspaceId: string
  name: string
  mainChatId: string
  /** Live agents per state (closed ones are not counted). */
  counts: Partial<Record<AgentState, number>>
  agents: PaletteAgent[]
}

/** An agent with the Conductor it belongs to. */
export interface AgentHit {
  agent: PaletteAgent
  conductor: PaletteConductor
}

/** Order of states in the agents list (`orderAgents`): the loud ones first. */
const STATE_RANK: Record<AgentState, number> = {
  'needs-you': 0,
  working: 1,
  later: 2,
  waiting: 3,
  ready: 4,
  done: 5,
  idle: 6,
  closed: 7
}

/**
 * Subsequence fuzzy score (the palette's own rule, lib/fuzzy.ts, kept here so main and tests share
 * it): every query letter in order, runs and word starts score more. Null = no match.
 */
export function fuzzy(query: string, target: string): number | null {
  const q = query.trim().toLowerCase().replace(/\s+/g, ' ')
  if (!q) return 0
  const t = target.toLowerCase()
  let ti = 0
  let run = 0
  let score = 0
  for (let qi = 0; qi < q.length; qi++) {
    const ch = q[qi]
    if (ch === ' ') continue
    const idx = t.indexOf(ch, ti)
    if (idx === -1) return null
    const contiguous = idx === ti
    const boundary = idx === 0 || /[\s\-_/.#·]/.test(t[idx - 1])
    run = contiguous ? run + 1 : 1
    score += contiguous ? run * 3 : 1
    if (boundary) score += 6
    score += Math.max(0, 4 - idx * 0.1)
    ti = idx + 1
  }
  return score + (q.length / Math.max(1, t.length)) * 6
}

/**
 * How well an agent fits a query, or null. Its id ("WD-79", "#142", "142") beats any words; then
 * the title alone (so "discve" finds "Creators discovery"), then title + id + project name.
 */
export function agentScore(a: PaletteAgent, projectName: string, query: string): number | null {
  const q = query.trim()
  if (!q) return 0
  const id = agentMatch({ title: a.title, ticket: a.ticket, key: a.key, summary: '' }, q)
  if (id >= 2) return 1000 + id * 100
  const words = q.toLowerCase()
  const title = a.title.toLowerCase()
  if (title.includes(words)) return 500 - title.indexOf(words)
  const ref = agentRef(a)
  const t = fuzzy(q, a.title)
  const all = fuzzy(q, `${a.title} ${ref} ${a.ticket != null ? `#${a.ticket}` : ''} ${projectName}`)
  if (t == null && all == null) return null
  return Math.max(t != null ? t + 4 : -Infinity, all ?? -Infinity)
}

/** The Conductor itself: by its project's name, or the word "conductor". */
export function conductorScore(c: PaletteConductor, query: string): number | null {
  const q = query.trim()
  if (!q) return 0
  const name = c.name.toLowerCase()
  if (name.includes(q.toLowerCase())) return 500 - name.indexOf(q.toLowerCase())
  const s = fuzzy(q, `${c.name} conductor`)
  return s
}

/** Every agent of every Conductor matching `query`, best first; open ones and closed ones apart. */
export function searchAgents(
  conductors: PaletteConductor[],
  query: string
): { open: AgentHit[]; closed: AgentHit[] } {
  const open: { hit: AgentHit; score: number }[] = []
  const closed: { hit: AgentHit; score: number }[] = []
  for (const conductor of conductors)
    for (const agent of conductor.agents) {
      const score = agentScore(agent, conductor.name, query)
      if (score == null) continue
      ;(agent.state === 'closed' ? closed : open).push({ hit: { agent, conductor }, score })
    }
  const order = (
    a: { hit: AgentHit; score: number },
    b: { hit: AgentHit; score: number }
  ): number =>
    b.score - a.score ||
    STATE_RANK[a.hit.agent.state] - STATE_RANK[b.hit.agent.state] ||
    b.hit.agent.updatedAt - a.hit.agent.updatedAt
  return { open: open.sort(order).map((x) => x.hit), closed: closed.sort(order).map((x) => x.hit) }
}

/** The agents that need the person, across every Conductor, newest first (the empty ⌘K leads with them). */
export function needsYouAgents(conductors: PaletteConductor[]): AgentHit[] {
  return conductors
    .flatMap((conductor) =>
      conductor.agents.filter((a) => a.state === 'needs-you').map((agent) => ({ agent, conductor }))
    )
    .sort((a, b) => b.agent.updatedAt - a.agent.updatedAt)
}

/**
 * A Conductor's state in a few words, loudest first: "2 need you · 3 working", "Working",
 * "10 waiting", "Idle" when it has no live agents.
 */
export function conductorLine(c: Pick<PaletteConductor, 'counts'>): {
  text: string
  tone: 'needs-you' | 'working' | 'quiet'
} {
  const n = (s: AgentState): number => c.counts[s] ?? 0
  const parts: string[] = []
  if (n('needs-you'))
    parts.push(n('needs-you') === 1 ? '1 needs you' : `${n('needs-you')} need you`)
  if (n('working')) parts.push(`${n('working')} working`)
  if (n('waiting')) parts.push(`${n('waiting')} waiting`)
  if (n('ready')) parts.push(`${n('ready')} to check`)
  if (!parts.length && n('done')) parts.push(`${n('done')} done`)
  const tone = n('needs-you') ? 'needs-you' : n('working') ? 'working' : 'quiet'
  return { text: parts.slice(0, 2).join(' · ') || 'No agents', tone }
}
