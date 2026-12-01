import { useEffect, useState } from 'react'
import {
  groupOf,
  groupSessions,
  type AgentFilter,
  type ConductorSession,
  type SessionGroupKey
} from '../../../shared/conductor'

export const PILL: Record<SessionGroupKey, string> = {
  'needs-you': 'Needs you',
  working: 'Working',
  later: 'Later',
  waiting: 'Waiting',
  ready: 'Ready to check',
  idle: 'Waiting',
  done: 'Done',
  closed: 'Closed'
}

/** The agents in the order the list shows them (status groups, newest first), closed ones left out. */
export function fleetOrder(sessions: ConductorSession[]): ConductorSession[] {
  return groupSessions(sessions)
    .filter((g) => g.key !== 'closed')
    .flatMap((g) => g.items)
}

/** "2 working · 1 needs you · 9 done": only the states that have an agent. */
export function fleetCounts(
  sessions: ConductorSession[]
): { key: SessionGroupKey; n: number; word: string }[] {
  const words: [SessionGroupKey, string][] = [
    ['working', 'working'],
    ['needs-you', 'needs you'],
    ['later', 'later'],
    ['waiting', 'waiting'],
    ['ready', 'to check'],
    ['done', 'done']
  ]
  return words
    .map(([key, word]) => ({
      key,
      word,
      n: sessions.filter((s) => groupOf(s) === key).length
    }))
    .filter((c) => c.n > 0)
}

/** A state of the strip: its words, the list filter it opens, and its agents in list order. */
export type FleetGroup = {
  key: 'needs-you' | 'working' | 'later' | 'waiting' | 'ready' | 'done'
  word: string
  filter: AgentFilter
  items: ConductorSession[]
}

const GROUPS: Omit<FleetGroup, 'items'>[] = [
  { key: 'needs-you', word: 'needs you', filter: 'needs' },
  { key: 'working', word: 'working', filter: 'working' },
  { key: 'later', word: 'later', filter: 'later' },
  { key: 'waiting', word: 'waiting', filter: 'waiting' },
  { key: 'ready', word: 'to check', filter: 'ready' },
  { key: 'done', word: 'done', filter: 'done' }
]

/** The strip's groups in the list's order (Needs you, Working, Waiting, Done), empty ones left out. */
export function fleetGroups(sessions: ConductorSession[]): FleetGroup[] {
  const order = fleetOrder(sessions)
  return GROUPS.map((g) => ({ ...g, items: order.filter((s) => groupOf(s) === g.key) })).filter(
    (g) => g.items.length > 0
  )
}

/**
 * How many tiles of each group fit in `budget` px, when a tile costs `tile` and a group that is
 * cut needs a "+N" costing `more`. The open agent shows whenever one tile fits (its tile is paid
 * first, wherever it is; the header card below names it anyway); then Needs you, Working, Waiting, Done in that order, each as far as the room goes. A
 * group with no room keeps only its label (which opens the list), never a lone "+N".
 * Returns, per group, the agents to show (in order) and how many are left out.
 */
export function fitFleet(
  groups: { items: { chatId: string }[] }[],
  openId: string,
  budget: number,
  tile: number,
  more: number
): { shown: string[]; hidden: number }[] {
  let room = budget
  if (room < tile) openId = ''
  const openIn = groups.findIndex((g) => g.items.some((s) => s.chatId === openId))
  if (openIn >= 0) room -= tile
  return groups.map((g, gi) => {
    const hasOpen = gi === openIn
    const rest = g.items.filter((s) => s.chatId !== openId)
    let k: number
    if (rest.length * tile <= room) k = rest.length
    else k = Math.max(0, Math.floor((room - more) / tile))
    k = Math.min(k, rest.length)
    const hidden = rest.length - k
    // A "+N" only beside tiles; a group with none shown is its label alone.
    const showsMore = hidden > 0 && (k > 0 || hasOpen)
    room -= k * tile + (showsMore ? more : 0)
    const keep = new Set(rest.slice(0, k).map((s) => s.chatId))
    const shown = g.items
      .filter((s) => s.chatId === openId || keep.has(s.chatId))
      .map((s) => s.chatId)
    return { shown, hidden: g.items.length - shown.length }
  })
}

/** The Conductor sent this agent something (the same event the list's baton listens to). */
export function useCue(workspaceId: string, chatId: string): { n: number; lit: boolean } {
  const [n, setN] = useState(0)
  const [lit, setLit] = useState(false)
  useEffect(() => {
    let t: number | undefined
    const off = window.cove.onConductorCue((p) => {
      if (p.workspaceId !== workspaceId || p.chatId !== chatId) return
      setN((v) => v + 1)
      setLit(true)
      window.clearTimeout(t)
      t = window.setTimeout(() => setLit(false), 3400)
    })
    return () => {
      off()
      window.clearTimeout(t)
    }
  }, [workspaceId, chatId])
  return { n, lit }
}

/** The same place within half a pixel (the interval's reads differ by rounding, never by a move). */
export function sameRect(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number }
): boolean {
  return (
    Math.abs(a.x - b.x) < 0.5 &&
    Math.abs(a.y - b.y) < 0.5 &&
    Math.abs(a.w - b.w) < 0.5 &&
    Math.abs(a.h - b.h) < 0.5
  )
}

/** Whether the dock in the store is this inspector's (its project and its agent): only then may it clear it. */
export function ownsDock(
  dock: { ws: string; chatId: string } | null | undefined,
  workspaceId: string,
  chatId: string
): boolean {
  return !!dock && dock.ws === workspaceId && dock.chatId === chatId
}
