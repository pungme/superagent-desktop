/**
 * Each Conductor agent's estimated progress, kept in memory and fed by its events as they happen
 * (watchConductor hands them in: no polling). The rules are in shared/agent-progress.ts.
 *
 * After a restart a track is rebuilt once, lazily, from the agent's saved events. How long a
 * project's agents usually take is kept per Mac (kv `conductor.runMs:<workspaceId>`, the last 20
 * finished runs) for the low-confidence time guess.
 */

import {
  estimateProgress,
  feedProgress,
  freshTrack,
  rawEstimate,
  typicalRun,
  type AgentProgress,
  type ProgressEvent,
  type ProgressTrack
} from '../shared/agent-progress'
import type { SessionGroupKey } from '../shared/conductor'

export interface ProgressDeps {
  /** A chat's saved events, oldest first (ts in ms, data JSON). */
  tail: (chatId: string, n: number) => { ts: number; data: string }[]
  kvGet: (key: string) => string | undefined
  kvSet: (key: string, value: string) => void
  /** Tell the windows (and the phone) the list changed. */
  changed: (workspaceId: string) => void
  now?: () => number
  /** Least time between two "changed" for one project (ms). */
  throttleMs?: number
}

interface Run {
  chat: string
  start: number
  ms: number
}

const SEED_EVENTS = 600
const KEEP_RUNS = 20

export interface ProgressKeeper {
  /** One event of a worker of `workspaceId`. Cheap; tells the windows only when the number moves. */
  onEvent(workspaceId: string, chatId: string, data: ProgressEvent): void
  /** What the cards show for this agent now; undefined when there is no honest number. */
  progressOf(workspaceId: string, chatId: string, group: SessionGroupKey): AgentProgress | undefined
  /** Nothing honest to read progress from yet (no task list, no report of its own). */
  unreadable(chatId: string): boolean
  /** Items on its own task list not completed yet; null when it keeps no list. */
  openTasks(chatId: string): number | null
  forget(chatId: string): void
}

export function createProgress(deps: ProgressDeps): ProgressKeeper {
  const now = deps.now ?? Date.now
  const throttleMs = deps.throttleMs ?? 1500
  const tracks = new Map<string, ProgressTrack>()
  const lastTold = new Map<string, number | null>()
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  const lastAt = new Map<string, number>()
  const typical = new Map<string, number | undefined>()

  const runsKey = (ws: string): string => `conductor.runMs:${ws}`
  const runsOf = (ws: string): Run[] => {
    try {
      const v = JSON.parse(deps.kvGet(runsKey(ws)) ?? '[]')
      return Array.isArray(v) ? v.filter((r) => r && typeof r.ms === 'number') : []
    } catch {
      return []
    }
  }
  const typicalOf = (ws: string): number | undefined => {
    if (!typical.has(ws)) typical.set(ws, typicalRun(runsOf(ws).map((r) => r.ms)))
    return typical.get(ws)
  }
  /** A finished turn: this run's length so far, replacing the same run's earlier entry. */
  const recordRun = (ws: string, chat: string, t: ProgressTrack): void => {
    if (t.startedAt == null || t.endedAt == null) return
    const ms = t.endedAt - t.startedAt
    if (ms < 5_000) return
    const runs = runsOf(ws).filter((r) => !(r.chat === chat && r.start === t.startedAt))
    runs.push({ chat, start: t.startedAt, ms })
    try {
      deps.kvSet(runsKey(ws), JSON.stringify(runs.slice(-KEEP_RUNS)))
    } catch {
      // the store is gone (quitting)
    }
    typical.delete(ws)
  }

  const seed = (chatId: string): ProgressTrack => {
    const t = freshTrack()
    try {
      for (const row of deps.tail(chatId, SEED_EVENTS)) {
        let d: ProgressEvent
        try {
          d = JSON.parse(row.data)
        } catch {
          continue
        }
        if (d && typeof d.kind === 'string') feedProgress(t, d, row.ts)
      }
    } catch {
      // no saved events
    }
    tracks.set(chatId, t)
    return t
  }
  const trackOf = (chatId: string): ProgressTrack => tracks.get(chatId) ?? seed(chatId)

  const tell = (ws: string): void => {
    if (timers.has(ws)) return
    const wait = Math.max(0, (lastAt.get(ws) ?? 0) + throttleMs - now())
    timers.set(
      ws,
      setTimeout(() => {
        timers.delete(ws)
        lastAt.set(ws, now())
        deps.changed(ws)
      }, wait)
    )
  }

  return {
    /** One event of a worker of `workspaceId`. Cheap; tells the windows only when the number moves. */
    onEvent(workspaceId: string, chatId: string, data: ProgressEvent): void {
      const t = trackOf(chatId)
      if (!feedProgress(t, data, now())) return
      if (data.kind === 'turn_end') recordRun(workspaceId, chatId, t)
      const group: SessionGroupKey = t.ended ? 'idle' : 'working'
      const pct =
        rawEstimate(t, { group, now: now(), typicalMs: typicalOf(workspaceId) })?.pct ?? null
      // A turn's end changes the card anyway (the summary); everything else only when it moved.
      if (data.kind !== 'turn_end' && lastTold.get(chatId) === pct) return
      lastTold.set(chatId, pct)
      tell(workspaceId)
    },
    /** What the cards show for this agent now; undefined when there is no honest number. */
    progressOf(
      workspaceId: string,
      chatId: string,
      group: SessionGroupKey
    ): AgentProgress | undefined {
      return estimateProgress(trackOf(chatId), {
        group,
        now: now(),
        typicalMs: typicalOf(workspaceId)
      })
    },
    /** Nothing honest to read progress from yet (no task list, no report of its own). */
    unreadable(chatId: string): boolean {
      const t = trackOf(chatId)
      return !t.todos?.length && Object.keys(t.tasks).length === 0 && !t.plan
    },
    openTasks(chatId: string): number | null {
      const t = trackOf(chatId)
      const list = t.todos?.length ? t.todos.map((x) => x.status) : Object.values(t.tasks)
      if (!list.length) return null
      return list.filter((x) => x !== 'completed').length
    },
    forget(chatId: string): void {
      tracks.delete(chatId)
      lastTold.delete(chatId)
    }
  }
}
