import { useEffect, useState } from 'react'
import {
  groupOf,
  groupSessions,
  type ConductorSession,
  type SessionGroupKey
} from '../../../shared/conductor'

export const PILL: Record<SessionGroupKey, string> = {
  'needs-you': 'Needs you',
  working: 'Working',
  waiting: 'Waiting',
  idle: 'Idle',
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
    ['waiting', 'waiting'],
    ['idle', 'idle'],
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
