import { alreadyReported, finishReportText, finishSig, type FinishItem } from '../shared/conductor-finish'

/**
 * Wakes a project's Conductor when agents it started finish a turn with a result or a question for
 * the person (shared/conductor-finish.ts decides which turns). No promise needed: this runs for
 * every finish. Agents finishing close together in one project go out as one message; each project
 * gets its own, to its own Main chat. Held while Main's turn runs or the person types to it, then
 * dropped for any agent Main already told the person about in the meantime.
 *
 * No Electron and no store import: everything comes in through `FinishDeps`, so the unit test runs
 * it with a fake clock.
 */

/** Quiet time after the last finish before the batch goes (more finishes join it). */
export const FINISH_DEBOUNCE_MS = 5_000
/** A batch never waits longer than this for more finishes. */
export const FINISH_MAX_WAIT_MS = 20_000
/** How often a held batch looks again while Main works or the person types. */
export const FINISH_HOLD_MS = 5_000
/** Sends tried before a batch is given up. */
const MAX_TRIES = 3

export interface FinishDeps {
  now: () => number
  /** The project and Main chat of a worker; null when it is not a Conductor's agent. */
  mainOf: (chatId: string) => { workspaceId: string; mainChatId: string } | null
  isGenerating: (chatId: string) => boolean
  /** The person is typing to this chat (a draft written in the last two minutes). */
  typing: (chatId: string) => boolean
  /** What Main said to the person since `at` (its replies), and Superagent's notices about agents. */
  mainSaidSince: (mainChatId: string, at: number) => string[]
  /** The agent got a new message from the person and works on it again (the result is old news). */
  workingAgain: (chatId: string, since: number) => boolean
  send: (chatId: string, text: string) => Promise<{ ok: boolean }>
  log?: (chatId: string, what: string) => void
  /** Test hooks: the timers. */
  setTimeout?: (f: () => void, ms: number) => unknown
  clearTimeout?: (t: unknown) => void
}

export interface FinishReporter {
  /** A worker's turn ended with something worth reporting. */
  add: (item: FinishItem) => void
  /** Batches waiting per project (tests). */
  pending: (workspaceId?: string) => number
  stop: () => void
}

interface Batch {
  mainChatId: string
  items: Map<string, FinishItem & { sig: string }>
  first: number
  timer?: unknown
  tries: number
}

export function createFinishReporter(deps: FinishDeps): FinishReporter {
  const st = deps.setTimeout ?? ((f, ms) => setTimeout(f, ms))
  const ct = deps.clearTimeout ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>))
  const batches = new Map<string, Batch>()
  /** Finishes already reported (or folded into a report): never twice. Bounded. */
  const sent: string[] = []
  const wasSent = (sig: string): boolean => sent.includes(sig)
  const markSent = (sig: string): void => {
    sent.push(sig)
    if (sent.length > 500) sent.splice(0, sent.length - 500)
  }

  function schedule(ws: string, b: Batch, ms: number): void {
    if (b.timer !== undefined) ct(b.timer)
    b.timer = st(() => void flush(ws), Math.max(0, ms))
  }

  async function flush(ws: string): Promise<void> {
    const b = batches.get(ws)
    if (!b) return
    b.timer = undefined
    // Never talk over Main's own turn or the person's draft: look again shortly.
    if (deps.isGenerating(b.mainChatId) || deps.typing(b.mainChatId)) {
      schedule(ws, b, FINISH_HOLD_MS)
      return
    }
    const items = [...b.items.values()].filter((i) => {
      if (wasSent(i.sig)) return false
      if (deps.workingAgain(i.chatId, i.at)) {
        deps.log?.(i.chatId, 'finish report dropped: the person sent it new work')
        return false
      }
      if (alreadyReported(i, deps.mainSaidSince(b.mainChatId, i.at))) {
        deps.log?.(i.chatId, 'finish report dropped: Main already told the person')
        markSent(i.sig)
        return false
      }
      return true
    })
    if (!items.length) {
      batches.delete(ws)
      return
    }
    items.sort((a, c) => a.at - c.at)
    let ok = false
    try {
      ok = (await deps.send(b.mainChatId, finishReportText(items))).ok !== false
    } catch {
      ok = false
    }
    if (ok) {
      for (const i of items) {
        markSent(i.sig)
        deps.log?.(i.chatId, `finish reported to Main (${i.kind})`)
      }
      // Finishes that arrived while this one was sending stay for the next batch.
      for (const i of items) if (b.items.get(i.chatId)?.sig === i.sig) b.items.delete(i.chatId)
      if (b.items.size) {
        b.first = deps.now()
        b.tries = 0
        schedule(ws, b, FINISH_DEBOUNCE_MS)
      } else batches.delete(ws)
      return
    }
    b.tries += 1
    if (b.tries >= MAX_TRIES) {
      for (const i of items) deps.log?.(i.chatId, 'finish report could not be sent')
      batches.delete(ws)
      return
    }
    schedule(ws, b, FINISH_HOLD_MS * 2)
  }

  return {
    add(item) {
      const main = deps.mainOf(item.chatId)
      if (!main) return
      const sig = finishSig(item.chatId, item.reply)
      if (wasSent(sig)) return
      let b = batches.get(main.workspaceId)
      if (!b) {
        b = { mainChatId: main.mainChatId, items: new Map(), first: deps.now(), tries: 0 }
        batches.set(main.workspaceId, b)
      }
      // One report per agent per batch: a later finish of the same agent replaces the earlier.
      b.items.set(item.chatId, { ...item, sig })
      const waited = deps.now() - b.first
      schedule(main.workspaceId, b, Math.min(FINISH_DEBOUNCE_MS, FINISH_MAX_WAIT_MS - waited))
    },
    pending(ws) {
      if (ws) return batches.get(ws)?.items.size ?? 0
      let n = 0
      for (const b of batches.values()) n += b.items.size
      return n
    },
    stop() {
      for (const b of batches.values()) if (b.timer !== undefined) ct(b.timer)
      batches.clear()
    }
  }
}
