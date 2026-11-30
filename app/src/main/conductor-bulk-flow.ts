import {
  bulkResultLine,
  willGo,
  type BulkFilter,
  type BulkPlan
} from '../shared/conductor-bulk-delete'
import type { BulkResult } from './conductor-cleanup-core'

/**
 * The life of one "delete these agents" request, with no Electron so it can be tested with fakes:
 * plan → ONE confirmation → a short Undo window (the agents are hidden, nothing is deleted yet) →
 * delete. Used by the Conductor's `conductor_delete_sessions` tool and by the Closed filter's
 * "Delete all closed".
 *
 * What may go is decided HERE from the plan and the person's ticks, never from ids a window sends:
 * a window can only tick agents that the plan listed as needing a tick.
 */
export const UNDO_MS = 8_000
export const ASK_TIMEOUT_MS = 10 * 60_000

export type BulkEvent =
  | { type: 'pending'; workspaceId: string; batchId: string; ids: string[]; ms: number }
  | {
      type: 'done'
      workspaceId: string
      batchId: string
      undone: boolean
      removed: number
      kept: number
    }

export interface FlowDeps {
  plan: (workspaceId: string, filter: BulkFilter) => Promise<BulkPlan>
  /** Shows the confirmation in a window; the ids of the agents ticked, or null when cancelled. */
  ask: (req: {
    requestId: string
    workspaceId: string
    filter: BulkFilter
    plan: BulkPlan
  }) => Promise<string[] | null>
  apply: (workspaceId: string, ids: string[], force: ReadonlySet<string>) => Promise<BulkResult>
  announce: (e: BulkEvent) => void
  undoMs?: number
}

export interface BulkFlow {
  /** Runs one request to its end and says what happened, in a line for the Conductor. */
  start: (workspaceId: string, filter: BulkFilter) => Promise<string>
  /** The Undo toast: true when a batch was waiting and is cancelled. */
  undo: (batchId: string) => boolean
}

export function createBulkFlow(d: FlowDeps): BulkFlow {
  let seq = 0
  const waiting = new Map<string, () => void>()

  const start = async (workspaceId: string, filter: BulkFilter): Promise<string> => {
    const plan = await d.plan(workspaceId, filter)
    const missing = plan.missing.length ? ` (no agent #${plan.missing.join(', #')})` : ''
    if (!plan.items.length) return `Nothing to delete: no agent matches${missing}.`
    if (!plan.items.some((i) => i.outcome !== 'refuse'))
      return `Nothing deleted: every agent that matches is running${missing}.`
    const requestId = `bulk-${Date.now().toString(36)}-${++seq}`
    const ticked = await d.ask({ requestId, workspaceId, filter, plan })
    if (ticked === null) return 'The person did not confirm: nothing was deleted.'
    const force = new Set(ticked)
    const ids = willGo(plan, force).map((i) => i.chatId)
    if (!ids.length) return 'The person confirmed no agent: nothing was deleted.'
    const batchId = `${requestId}-b`
    const ms = d.undoMs ?? UNDO_MS
    d.announce({ type: 'pending', workspaceId, batchId, ids, ms })
    const undone = await new Promise<boolean>((resolve) => {
      const t = setTimeout(() => {
        waiting.delete(batchId)
        resolve(false)
      }, ms)
      waiting.set(batchId, () => {
        clearTimeout(t)
        waiting.delete(batchId)
        resolve(true)
      })
    })
    if (undone) {
      d.announce({ type: 'done', workspaceId, batchId, undone: true, removed: 0, kept: 0 })
      return bulkResultLine({ removed: 0, kept: [], undone: true })
    }
    const r = await d.apply(workspaceId, ids, force)
    d.announce({
      type: 'done',
      workspaceId,
      batchId,
      undone: false,
      removed: r.removed.length,
      kept: r.kept.length
    })
    return bulkResultLine({ removed: r.removed.length, kept: r.kept })
  }

  const undo = (batchId: string): boolean => {
    const f = waiting.get(batchId)
    if (!f) return false
    f()
    return true
  }
  return { start, undo }
}
