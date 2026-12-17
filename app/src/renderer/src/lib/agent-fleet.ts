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
  idle: 'Stopped',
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
    ['done', 'done'],
    ['idle', 'stopped']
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
  key: 'needs-you' | 'working' | 'later' | 'waiting' | 'ready' | 'done' | 'idle'
  word: string
  filter: AgentFilter
  items: ConductorSession[]
}

const GROUPS: Omit<FleetGroup, 'items'>[] = [
  { key: 'needs-you', word: 'needs you', filter: 'needs' },
  { key: 'ready', word: 'to check', filter: 'ready' },
  { key: 'working', word: 'working', filter: 'working' },
  { key: 'later', word: 'later', filter: 'later' },
  { key: 'waiting', word: 'waiting', filter: 'waiting' },
  { key: 'done', word: 'done', filter: 'done' },
  { key: 'idle', word: 'stopped', filter: 'stopped' }
]

/** The strip's groups in the list's order (Needs you, Ready to check, Working, Waiting, Done), empty ones left out. */
export function fleetGroups(sessions: ConductorSession[]): FleetGroup[] {
  const order = fleetOrder(sessions)
  return GROUPS.map((g) => ({ ...g, items: order.filter((s) => groupOf(s) === g.key) })).filter(
    (g) => g.items.length > 0
  )
}

/**
 * How many chips of the strip sit past its right edge (more than half a pixel), from each chip's
 * right edge in screen px. The "+N" shows only while this is above 0: only when the row truly
 * overflows, and only for what is really out of sight.
 */
export function chipsPast(rights: number[], edge: number): number {
  return rights.filter((r) => r > edge + 0.5).length
}

/**
 * The scrollLeft that brings an item fully into a sideways-scrolling row with `pad` px to spare,
 * moving as little as possible (none when it is already in view). Positions are in the row's
 * content coordinates (an item's offsetLeft), `max` is scrollWidth - clientWidth.
 */
export function scrollToShow(
  view: { left: number; width: number; max: number },
  item: { left: number; width: number },
  pad = 24
): number {
  const clamp = (v: number): number => Math.max(0, Math.min(view.max, Math.round(v)))
  if (item.left - pad < view.left) return clamp(item.left - pad)
  if (item.left + item.width + pad > view.left + view.width)
    return clamp(item.left + item.width + pad - view.width)
  return clamp(view.left)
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
