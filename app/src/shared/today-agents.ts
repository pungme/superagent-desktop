/**
 * What Today says about the agents, in the Conductor's model: what needs the person, what is
 * moving, what landed today. Pure (no Electron, no window), so the grouping is tested on its own.
 * The states are the agents list's own (`stateOf`, shared/conductor-state.ts); nothing is judged
 * again here.
 */
import { activityAt, agentRef, stateOf, type ConductorSession } from './conductor'
import type { AgentState } from './conductor-state'

export interface TodayConductor {
  workspaceId: string
  name: string
  mainChatId: string
  sessions: ConductorSession[]
}

export interface TodayAgent {
  workspaceId: string
  project: string
  s: ConductorSession
  state: AgentState
  /** When it last did something (ms). */
  at: number
}

export interface TodayAgents {
  /** An open question or permission, or a sign-in: only the person can move it. */
  needsYou: TodayAgent[]
  /** Finished its side, waits for the person's eyes. */
  ready: TodayAgent[]
  /** Working first, then Later and Waiting. */
  moving: TodayAgent[]
  /** Done today (a reviewer's verdict is not work that landed). */
  landed: TodayAgent[]
  working: number
  waiting: number
  /** Stopped with nothing to wait on: quiet, never listed. */
  stopped: number
}

/** A review agent, as the list names it: "Review: …". */
const isReview = (s: ConductorSession): boolean => /^review\b/i.test(s.title.trim())

export function startOfDay(now: number): number {
  const d = new Date(now)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

const MOVING_RANK: Partial<Record<AgentState, number>> = { working: 0, later: 1, waiting: 2 }

export function buildToday(conductors: TodayConductor[], now: number): TodayAgents {
  const out: TodayAgents = {
    needsYou: [],
    ready: [],
    moving: [],
    landed: [],
    working: 0,
    waiting: 0,
    stopped: 0
  }
  const midnight = startOfDay(now)
  for (const c of conductors) {
    for (const s of c.sessions) {
      const state = stateOf(s)
      const a: TodayAgent = {
        workspaceId: c.workspaceId,
        project: c.name,
        s,
        state,
        at: activityAt(s)
      }
      if (state === 'needs-you') out.needsYou.push(a)
      else if (state === 'ready') out.ready.push(a)
      else if (state === 'working' || state === 'later' || state === 'waiting') {
        out.moving.push(a)
        if (state === 'working') out.working++
        if (state === 'waiting') out.waiting++
      } else if (state === 'idle') out.stopped++
      else if (state === 'done' && a.at >= midnight && !isReview(s)) out.landed.push(a)
    }
  }
  const newest = (x: TodayAgent, y: TodayAgent): number =>
    y.at - x.at || agentRef(x.s).localeCompare(agentRef(y.s))
  out.needsYou.sort(newest)
  out.ready.sort(newest)
  out.landed.sort(newest)
  out.moving.sort((x, y) => MOVING_RANK[x.state]! - MOVING_RANK[y.state]! || newest(x, y))
  return out
}

/** The line under a Needs-you agent's title: its permission, its question, or its sign-in. */
export function attentionLine(s: ConductorSession): string {
  // The permission first, as in the card its Decide opens: the question is asked after it.
  if (s.approval) return s.approval.line || s.approval.preview.split('\n')[0]
  if (s.ask?.question) return s.ask.question
  if (s.signIn) return `${s.signIn.who}'s sign-in expired`
  return s.summary || s.stateWhy || ''
}

/** The line under any other agent: where it stands, never a message it received. */
export function standingLine(s: ConductorSession): string {
  return s.latest || s.summary || s.preview || s.stateWhy || ''
}

/** How many agents each project has in this list (for the Conductors strip). */
export function perProject(list: readonly { workspaceId: string }[]): Map<string, number> {
  const m = new Map<string, number>()
  for (const a of list) m.set(a.workspaceId, (m.get(a.workspaceId) ?? 0) + 1)
  return m
}

/** "2 need you · 3 to check · 5 working · 4 landed", only the parts that are not zero. `needs`: every row under Needs you. */
export function todayHeadline(t: TodayAgents, needs = t.needsYou.length): string {
  const parts: string[] = []
  if (needs) parts.push(`${needs} ${needs === 1 ? 'needs' : 'need'} you`)
  if (t.ready.length) parts.push(`${t.ready.length} to check`)
  if (t.working) parts.push(`${t.working} working`)
  if (t.waiting) parts.push(`${t.waiting} waiting`)
  if (t.landed.length) parts.push(`${t.landed.length} landed today`)
  return parts.join(' · ')
}
