/**
 * ⌘K's view of the Conductors (2026-12-02, the person: "cmd k should also show conductor and agent.
 * it should look a bit different" … "like support conductor natively please"). Main sends every
 * project's Conductor with all its agents, closed ones too (`conductor:directory`, no git); the
 * palette ranks them here. Pure, so the ranking is tested without a window.
 */
import { agentRef, idMatch, type AgentTopic } from './conductor'
import { findWord, prepare, queryWords, wordsScore } from './agent-fuzzy'
import type { AgentState } from './conductor-state'
import { STATE_RANK } from './agent-groups'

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
  /**
   * The project's folder and kind, so its icon can be drawn for a project the window's tree does
   * not hold (the window lists only the active Space; Conductors of every Space are searched).
   */
  path?: string
  kind?: string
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

/**
 * The words' score (agent-fuzzy.ts, 1111..3299) on the palette's scale, where a plain result's
 * label substring is ~500 and its scattered letters 10-60 (`plainScore` in CommandPalette): a
 * word at the start of a title ~530, a typo or a word inside one lower.
 */
const onPaletteScale = (words: number): number => 200 + words / 10

/**
 * How well an agent fits a query, or null. Its id ("WD-79", "#142", "142") beats any words; then
 * the agents search's fuzzy words (`wordsScore`, the same rules as the Conductor's list and the
 * phone): its title first, then its id as text, then its project's name.
 */
export function agentScore(a: PaletteAgent, projectName: string, query: string): number | null {
  const q = query.trim()
  if (!q) return 0
  const id = idMatch({ title: a.title, ticket: a.ticket, key: a.key, summary: '' }, q)
  if (id >= 2) return 1000 + id * 100
  const ref = `${agentRef(a)} ${a.ticket != null ? `#${a.ticket}` : ''}`
  const w = wordsScore(queryWords(q), [a.title, ref, projectName])
  return w > 0 ? onPaletteScale(w) : null
}

/** The Conductor itself: by its project's name, or the word "conductor" (same fuzzy words). */
export function conductorScore(c: PaletteConductor, query: string): number | null {
  const q = query.trim()
  if (!q) return 0
  const w = wordsScore(queryWords(q), [c.name, 'conductor'])
  return w > 0 ? onPaletteScale(w) : null
}

/**
 * Where the Conductors section sits among the searched sections (2026-12-19, the person on "crew"
 * listing eight agents above the opencrew Conductor: "maybe here still show conductor first").
 * A Conductor whose name (or the word "conductor") holds every word of the query, typo-free, leads:
 * above any agent's words and any plain result, below only an agent picked by its id ("#142",
 * "WD-79", which scores 1000+). A Conductor found only through a typo keeps its own score.
 */
export const CONDUCTOR_LEAD = 999

export function conductorSectionScore(c: PaletteConductor, query: string): number | null {
  const s = conductorScore(c, query)
  if (s == null || !query.trim()) return s
  const fields = [prepare(c.name), prepare('conductor')]
  const exact = queryWords(query).every((w) => fields.some((p) => findWord(w, p)?.edits === 0))
  return exact ? CONDUCTOR_LEAD : s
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
