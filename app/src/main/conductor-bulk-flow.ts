import {
  bulkResultLine,
  stayedNote,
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
  | {
      type: 'pending'
      workspaceId: string
      batchId: string
      ids: string[]
      ms: number
      /** One agent: its name, for "Deleting WD-299 Backend latency fix…". */
      label?: string
    }
  | {
      type: 'done'
      workspaceId: string
      batchId: string
      undone: boolean
      removed: number
      kept: number
      label?: string
      /** Folders that are still there, in words, when the person was not told before. */
      note?: string
    }

/** What the card's own Delete may say about an agent with commits not on main. */
export type OneChoice = 'merge' | 'keep' | 'discard'

/** The answer to one card's Delete, for the window. */
export type OneResult =
  /** Nothing in the way: hidden now, an Undo toast, deleted after it. */
  | { kind: 'started' }
  /** Something that needs a look (unsaved files, an unreadable folder…): the confirmation card is up. */
  | { kind: 'asked' }
  /** Commits not on main: the window asks merge & delete / keep branch / discard. */
  | {
      kind: 'choose'
      title: string
      ticket: number | null
      unmerged: number | null
      branch: string | null
    }
  | { kind: 'running' }
  | { kind: 'gone' }
  | { kind: 'failed'; why: string }

/** The same look without the delete: what a Delete would meet now. Starts nothing, shows nothing. */
export type OneLook =
  | Extract<OneResult, { kind: 'choose' | 'running' | 'gone' }>
  /** Nothing would be lost: a Delete would go at once. */
  | { kind: 'clear' }
  /** Something a Delete would show first (unsaved files, an unreadable folder…). */
  | { kind: 'holds' }

export interface FlowDeps {
  plan: (workspaceId: string, filter: BulkFilter) => Promise<BulkPlan>
  /**
   * Shows the confirmation in a window; the ids of the agents ticked, or null when cancelled.
   * `onStays`: called before the answer with the agents whose folder the check said stays.
   */
  ask: (
    req: {
      requestId: string
      workspaceId: string
      filter: BulkFilter
      plan: BulkPlan
      by?: 'agent'
    },
    onStays: (ids: string[]) => void
  ) => Promise<string[] | null>
  apply: (
    workspaceId: string,
    ids: string[],
    force: ReadonlySet<string>,
    keepFolder?: ReadonlySet<string>
  ) => Promise<BulkResult>
  announce: (e: BulkEvent) => void
  /** Its branch's commits not on main and the branch name, for the choice (null when unknown). */
  unmergedOf?: (chatId: string) => Promise<{ unmerged: number | null; branch: string | null }>
  /**
   * Before one card's Delete: 'working' when it really works (a turn, background tasks), else its
   * idle process (awake, doing nothing) is put to sleep so the plan does not read it as running.
   */
  prepare?: (chatId: string) => 'working' | 'ready'
  /** Lands its branch on main (the close flow's merge). */
  merge?: (
    workspaceId: string,
    chatId: string
  ) => Promise<{ ok: true } | { ok: false; why: string }>
  undoMs?: number
}

export interface BulkFlow {
  /** Runs one request to its end and says what happened, in a line for the Conductor. */
  start: (workspaceId: string, filter: BulkFilter, by?: 'agent') => Promise<string>
  /**
   * One agent's Delete from its card. Answers at once (the Undo window runs on); `choice` is the
   * person's answer to the unmerged question.
   */
  deleteOne: (workspaceId: string, chatId: string, choice?: OneChoice) => Promise<OneResult>
  /** What `deleteOne` would meet, for asking again after a change. Never deletes. */
  lookOne: (workspaceId: string, chatId: string) => Promise<OneLook>
  /** The Undo toast: true when a batch was waiting and is cancelled. */
  undo: (batchId: string) => boolean
}

const nameOf = (i: { title: string; ticket: number | null }): string =>
  i.title || (i.ticket != null ? `#${i.ticket}` : 'agent')

/**
 * Whose folder the plan says stays. A promise: it travels with the delete, which would otherwise judge
 * afresh and take a folder whose other chat has gone by then (deleted together, 2026-12-31).
 */
const saidToStay = (plan: BulkPlan): Set<string> =>
  new Set(plan.items.filter((i) => i.folderStays).map((i) => i.chatId))

export function createBulkFlow(d: FlowDeps): BulkFlow {
  let seq = 0
  const waiting = new Map<string, () => void>()

  /** Hide, wait out the Undo window, then delete (judged again). */
  const run = async (
    workspaceId: string,
    batchId: string,
    ids: string[],
    force: ReadonlySet<string>,
    keepFolder?: ReadonlySet<string>,
    label?: string,
    /** Who the person was told about before the yes: not said again. */
    told: ReadonlySet<string> = new Set()
  ): Promise<string> => {
    const ms = d.undoMs ?? UNDO_MS
    d.announce({ type: 'pending', workspaceId, batchId, ids, ms, ...(label ? { label } : {}) })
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
      d.announce({
        type: 'done',
        workspaceId,
        batchId,
        undone: true,
        removed: 0,
        kept: 0,
        ...(label ? { label } : {})
      })
      return bulkResultLine({ removed: 0, kept: [], undone: true })
    }
    const r = keepFolder?.size
      ? await d.apply(workspaceId, ids, force, keepFolder)
      : await d.apply(workspaceId, ids, force)
    const note = stayedNote(
      (r.stays ?? []).filter((s) => s.refused || !told.has(s.chatId)),
      ids.length === 1
    )
    d.announce({
      type: 'done',
      workspaceId,
      batchId,
      undone: false,
      removed: r.removed.length,
      kept: r.kept.length,
      ...(label ? { label } : {}),
      ...(note ? { note } : {})
    })
    return `${bulkResultLine({ removed: r.removed.length, kept: r.kept })}${note ? ` ${note}` : ''}`
  }

  const confirmThenRun = async (
    workspaceId: string,
    filter: BulkFilter,
    plan: BulkPlan,
    by?: 'agent'
  ): Promise<string> => {
    const requestId = `bulk-${Date.now().toString(36)}-${++seq}`
    // What the plan said and what the check said later: either one holds.
    const stays = saidToStay(plan)
    const ticked = await d.ask(
      { requestId, workspaceId, filter, plan, ...(by ? { by } : {}) },
      (said) => said.forEach((id) => stays.add(id))
    )
    if (ticked === null) return 'The person did not confirm: nothing was deleted.'
    const force = new Set(ticked)
    const ids = willGo(plan, force).map((i) => i.chatId)
    if (!ids.length) return 'The person confirmed no agent: nothing was deleted.'
    const one = plan.items.length === 1 ? nameOf(plan.items[0]) : undefined
    return run(workspaceId, `${requestId}-b`, ids, force, stays, one, stays)
  }

  const start = async (workspaceId: string, filter: BulkFilter, by?: 'agent'): Promise<string> => {
    const plan = await d.plan(workspaceId, filter)
    const missing = plan.missing.length ? ` (no agent #${plan.missing.join(', #')})` : ''
    if (!plan.items.length) return `Nothing to delete: no agent matches${missing}.`
    if (!plan.items.some((i) => i.outcome !== 'refuse'))
      return `Nothing deleted: every agent that matches is running${missing}.`
    return confirmThenRun(workspaceId, filter, plan, by)
  }

  const quietly = (p: Promise<unknown>): void => void p.catch(() => undefined)

  type Seen =
    | { kind: 'running' | 'gone' }
    | { kind: 'item'; plan: BulkPlan; item: BulkPlan['items'][number]; branch: BranchRead }
  type BranchRead = Promise<{ unmerged: number | null; branch: string | null } | null>
  const see = async (workspaceId: string, chatId: string): Promise<Seen> => {
    if (d.prepare?.(chatId) === 'working') return { kind: 'running' }
    // The branch's commit count is read beside the plan, not after it: the two git reads used to
    // run one behind the other before the window heard anything. Never blocks, never throws.
    const branch: BranchRead = d.unmergedOf
      ? d.unmergedOf(chatId).then(
          (g) => g,
          () => null
        )
      : Promise.resolve(null)
    const plan = await d.plan(workspaceId, { kind: 'chats', ids: [chatId] })
    const item = plan.items[0]
    if (!item) return { kind: 'gone' }
    if (item.outcome === 'refuse') return { kind: 'running' }
    return { kind: 'item', plan, item, branch }
  }
  const choice3 = async (
    item: BulkPlan['items'][number],
    branch: BranchRead
  ): Promise<Extract<OneResult, { kind: 'choose' }>> => {
    const g = await branch
    return {
      kind: 'choose',
      title: item.title,
      ticket: item.ticket,
      unmerged: g?.unmerged ?? null,
      branch: g?.branch ?? null
    }
  }

  const lookOne = async (workspaceId: string, chatId: string): Promise<OneLook> => {
    const seen = await see(workspaceId, chatId)
    if (seen.kind !== 'item') return { kind: seen.kind }
    if (seen.item.outcome === 'go') return { kind: 'clear' }
    if (seen.item.reason !== 'unmerged') return { kind: 'holds' }
    return choice3(seen.item, seen.branch)
  }

  const deleteOne = async (
    workspaceId: string,
    chatId: string,
    choice?: OneChoice
  ): Promise<OneResult> => {
    const filter: BulkFilter = { kind: 'chats', ids: [chatId] }
    const seen = await see(workspaceId, chatId)
    if (seen.kind !== 'item') return { kind: seen.kind }
    let { plan, item } = seen
    const batch = (): string => `one-${Date.now().toString(36)}-${++seq}`
    const label = nameOf(item)
    if (item.outcome === 'go') {
      quietly(run(workspaceId, batch(), [chatId], new Set(), saidToStay(plan), label))
      return { kind: 'started' }
    }
    if (item.reason !== 'unmerged') {
      // Unsaved files, an unreadable folder, edits in the project folder: the card that lists them.
      quietly(confirmThenRun(workspaceId, filter, plan))
      return { kind: 'asked' }
    }
    if (!choice) return choice3(item, seen.branch)
    if (choice === 'keep') {
      quietly(run(workspaceId, batch(), [chatId], new Set([chatId]), new Set([chatId]), label, new Set([chatId])))
      return { kind: 'started' }
    }
    if (choice === 'discard') {
      quietly(run(workspaceId, batch(), [chatId], new Set([chatId]), saidToStay(plan), label))
      return { kind: 'started' }
    }
    if (!d.merge) return { kind: 'failed', why: 'Merging is not available here.' }
    const m = await d.merge(workspaceId, chatId)
    if (!m.ok) return { kind: 'failed', why: m.why }
    // Landed: judged again, it is now an agent with nothing to lose.
    plan = await d.plan(workspaceId, filter)
    item = plan.items[0]
    if (!item) return { kind: 'gone' }
    if (item.outcome === 'refuse') return { kind: 'running' }
    if (item.outcome !== 'go')
      return {
        kind: 'failed',
        why: `Merged, but ${item.flag ?? 'something still holds it'}, so it was not deleted.`
      }
    quietly(run(workspaceId, batch(), [chatId], new Set(), saidToStay(plan), label))
    return { kind: 'started' }
  }

  const undo = (batchId: string): boolean => {
    const f = waiting.get(batchId)
    if (!f) return false
    f()
    return true
  }
  return { start, deleteOne, lookOne, undo }
}
