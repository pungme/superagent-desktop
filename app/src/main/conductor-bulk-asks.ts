import type { BulkAsk, BulkSettled } from '../shared/conductor-bulk-delete'
import type { TriageEvent, TriageItem } from '../shared/conductor-triage'
import type { WireBulkAsk, WireBulkEvent, WireBulkUndo } from '../shared/companion-protocol'
import { ASK_TIMEOUT_MS, type BulkEvent } from './conductor-bulk-flow'

/**
 * The open "Delete 31 closed agents?" questions, owned by main and shown in every window AND on
 * every phone (2026-12-26, "why cant i approve from ipad": they went to the Mac's windows only).
 * No Electron here, so it is tested with fakes.
 *
 * One question, many places it is shown: the first answer counts and closes it everywhere
 * (`settled`), a later one is told it is gone. What an answer may delete is cut here, never by the
 * place it came from: agents of the plan that needed a tick, minus those the check kept.
 */

export type AnswerResult = 'ok' | 'gone' | 'checking'

export interface BulkAsksDeps {
  /** Every window of the Mac. */
  windows: (
    channel: 'conductor:bulk-ask' | 'conductor:triage-event' | 'conductor:bulk-event',
    payload: BulkAsk | TriageEvent | BulkEvent | BulkSettled
  ) => void
  /** Every phone that can show it. */
  phones: (e: WireBulkEvent) => void
  /** A question is over (answered or run out): stop its check. */
  over: (requestId: string) => void
  timeoutMs?: number
  now?: () => number
}

interface Open {
  ask: BulkAsk
  resolve: (ticked: string[] | null) => void
  onStays?: (ids: string[]) => void
  timer: ReturnType<typeof setTimeout>
  progress: { done: number; total: number } | null
  sorted: TriageItem[] | null
  failed: boolean
}

/** Facts behind "Show me" on a phone: enough to decide by, not a whole folder's list. */
const MAX_DETAILS = 30

const wireItem = (i: TriageItem): TriageItem =>
  i.details.length > MAX_DETAILS
    ? {
        ...i,
        details: [...i.details.slice(0, MAX_DETAILS), `and ${i.details.length - MAX_DETAILS} more`]
      }
    : i

export class BulkAsks {
  private open = new Map<string, Open>()
  private undo = new Map<string, WireBulkUndo & { until: number }>()
  private now: () => number

  constructor(private d: BulkAsksDeps) {
    this.now = d.now ?? Date.now
  }

  /**
   * Shows the question everywhere and waits for the first answer (null: cancelled, or it ran out).
   * `onStays` hears, right before a yes, whose folder the check said stays: from main's own check.
   */
  ask(ask: BulkAsk, onStays?: (ids: string[]) => void): Promise<string[] | null> {
    return new Promise((resolve) => {
      const o: Open = {
        ask,
        resolve,
        onStays,
        timer: setTimeout(
          () => this.settle(ask.requestId, null, 'expired'),
          this.d.timeoutMs ?? ASK_TIMEOUT_MS
        ),
        progress: null,
        sorted: null,
        failed: false
      }
      this.open.set(ask.requestId, o)
      this.d.windows('conductor:bulk-ask', ask)
      this.d.phones({ type: 'ask', ask: this.wire(o) })
    })
  }

  get(requestId: string): BulkAsk | null {
    return this.open.get(requestId)?.ask ?? null
  }

  /** The check's news, kept so a place that opens the question later sees where it stands. */
  triage(e: TriageEvent): void {
    const o = this.open.get(e.requestId)
    if (!o) return
    if (e.type === 'progress') o.progress = { done: e.done, total: e.total }
    else {
      o.sorted = e.items
      o.failed = !!e.failed
    }
    this.d.windows('conductor:triage-event', e)
    this.d.phones(
      e.type === 'progress'
        ? { type: 'progress', requestId: e.requestId, done: e.done, total: e.total }
        : {
            type: 'sorted',
            requestId: e.requestId,
            items: e.items.map(wireItem),
            ...(e.failed ? { failed: true } : {})
          }
    )
  }

  /** The last news again, for a window that opened the question after another place started the check. */
  repeat(requestId: string): void {
    const o = this.open.get(requestId)
    if (!o) return
    if (o.sorted)
      this.d.windows('conductor:triage-event', {
        type: 'done',
        requestId,
        items: o.sorted,
        ...(o.failed ? { failed: true } : {})
      })
    else if (o.progress)
      this.d.windows('conductor:triage-event', { type: 'progress', requestId, ...o.progress })
  }

  /**
   * The person's answer: the ids that may go though something needed a look, or null for Cancel.
   * A yes while the check still runs is refused: nothing was saved from those agents yet.
   */
  answer(requestId: string, ticked: string[] | null): AnswerResult {
    const o = this.open.get(requestId)
    if (!o) return 'gone'
    if (!ticked) {
      this.settle(requestId, null, 'cancelled')
      return 'ok'
    }
    const tick = new Set(o.ask.plan.items.filter((i) => i.outcome === 'tick').map((i) => i.chatId))
    if (tick.size && !o.sorted) return 'checking'
    const may = new Set(o.sorted?.filter((i) => i.verdict !== 'keep').map((i) => i.chatId))
    this.settle(
      requestId,
      ticked.filter((id) => tick.has(id) && may.has(id)),
      'confirmed'
    )
    return 'ok'
  }

  /** What became of a confirmed delete: the Undo window, then the result. */
  event(e: BulkEvent): void {
    if (e.type === 'pending') {
      const u: WireBulkUndo = {
        batchId: e.batchId,
        workspaceId: e.workspaceId,
        ids: e.ids,
        ms: e.ms,
        ...(e.label ? { label: e.label } : {})
      }
      this.undo.set(e.batchId, { ...u, until: this.now() + e.ms })
      this.d.phones({ type: 'pending', undo: u })
    } else {
      this.undo.delete(e.batchId)
      this.d.phones({
        type: 'done',
        batchId: e.batchId,
        workspaceId: e.workspaceId,
        undone: e.undone,
        removed: e.removed,
        kept: e.kept,
        ...(e.label ? { label: e.label } : {}),
        ...(e.note ? { note: e.note } : {})
      })
    }
    this.d.windows('conductor:bulk-event', e)
  }

  /** Everything open now, for a phone that just connected; it replaces what the phone held. */
  snapshot(): Extract<WireBulkEvent, { type: 'state' }> {
    const now = this.now()
    return {
      type: 'state',
      asks: [...this.open.values()].map((o) => this.wire(o)),
      undo: [...this.undo.values()].map(({ until, ...u }) => ({
        ...u,
        ms: Math.max(0, until - now)
      }))
    }
  }

  private settle(requestId: string, ticked: string[] | null, how: BulkSettled['how']): void {
    const o = this.open.get(requestId)
    if (!o) return
    clearTimeout(o.timer)
    this.open.delete(requestId)
    this.d.over(requestId)
    const e: BulkSettled = {
      type: 'settled',
      requestId,
      workspaceId: o.ask.workspaceId,
      how
    }
    this.d.windows('conductor:bulk-event', e)
    this.d.phones(e)
    if (ticked) o.onStays?.((o.sorted ?? []).filter((i) => i.folderStays).map((i) => i.chatId))
    o.resolve(ticked)
  }

  private wire(o: Open): WireBulkAsk {
    const { requestId, workspaceId, filter, plan, by } = o.ask
    return {
      requestId,
      workspaceId,
      filter: filter.kind,
      ...(by ? { by } : {}),
      items: plan.items.map((i) => ({
        chatId: i.chatId,
        ticket: i.ticket,
        title: i.title,
        closedAt: i.closedAt,
        outcome: i.outcome,
        hasFolder: i.hasFolder,
        ...(i.folderStays ? { folderStays: i.folderStays } : {}),
        ...(i.flag ? { flag: i.flag } : {})
      })),
      missing: plan.missing,
      ...(plan.projectEdits
        ? {
            projectEdits: {
              count: plan.projectEdits.files.length,
              files: plan.projectEdits.files.slice(0, 200),
              beforeAgents: plan.projectEdits.beforeAgents
            }
          }
        : {}),
      ...(o.progress ? { progress: o.progress } : {}),
      ...(o.sorted ? { sorted: o.sorted.map(wireItem) } : {}),
      ...(o.failed ? { failed: true } : {})
    }
  }
}
