import {
  alreadyReported,
  finishReportText,
  finishSig,
  plainFinishLine,
  type FinishItem
} from '../shared/conductor-finish'

/**
 * Wakes a project's Conductor when agents it started finish a turn with a result or a question for
 * the person (shared/conductor-finish.ts decides which turns). No promise needed: this runs for
 * every finish. Agents finishing close together in one project go out as one message; each project
 * gets its own, to its own Main chat. Held while Main's turn runs or the person types to it, then
 * dropped for any agent Main already told the person about in the meantime.
 *
 * Delivery is owned by the app, not by the model or a promise: `pending` (read from the store) lists
 * every agent that is Done / needs the person and has not been reported; `sweep` (on start, every
 * 30 s, after each finish) gets each one into Main's chat, in order, one message per agent. An agent
 * counts as reported (`markReported`, persisted) only once Main's own reply names it, or the app has
 * posted the plain line itself (`postPlain`) because Main did not.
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
/** Sends tried before a batch is given up (the sweep puts the agent back). */
const MAX_TRIES = 3
/** An unreported finished agent is picked up by the sweep after this long. */
export const FINISH_SAFETY_MS = 60_000
/** After a send, Main gets this long to name the agent in a reply before it is asked once more. */
export const FINISH_VERIFY_MS = 90_000
/** A held batch goes out anyway after this long (the send queues behind Main's own turn). */
export const FINISH_HOLD_CAP_MS = 10 * 60_000
/** Sweeps that put an unsent agent back before the app posts the plain line itself. */
const MAX_FORCED = 3

export interface FinishDeps {
  now: () => number
  /** The project and Main chat of a worker; null when it is not a Conductor's agent. */
  mainOf: (chatId: string) => { workspaceId: string; mainChatId: string } | null
  isGenerating: (chatId: string) => boolean
  /** The latest Main turn failed: report directly rather than prompting the broken provider. */
  mainFailed?: (chatId: string) => boolean
  /** The person is typing to this chat (a draft written in the last two minutes). */
  typing: (chatId: string) => boolean
  /** What Main said to the person since `at` (its replies), and Superagent's notices about agents. */
  mainSaidSince: (mainChatId: string, at: number, opts?: { assistantOnly?: boolean }) => string[]
  /** The agent got a new message from the person and works on it again (the result is old news). */
  workingAgain: (chatId: string, since: number) => boolean
  send: (chatId: string, text: string) => Promise<{ ok: boolean }>
  /** The whole finish order is in Main's conversation; `sent`: it has just gone there. */
  orderKnown?: (mainChatId: string, sent?: boolean) => boolean
  /** Every agent that is Done / needs the person right now and has no persisted report mark. Oldest first. */
  pending?: () => FinishItem[]
  /** Persist "reported" for this finish (set only once it is really in Main's chat). */
  markReported?: (chatId: string, sig: string) => void
  /** The app itself writes a line into Main's chat (no model involved). */
  postPlain?: (mainChatId: string, text: string) => void
  log?: (chatId: string, what: string) => void
  /** Test hooks: the timers. */
  setTimeout?: (f: () => void, ms: number) => unknown
  clearTimeout?: (t: unknown) => void
}

export interface FinishReporter {
  /** A worker's turn ended with something worth reporting (the fast path; the sweep is the net). */
  add: (item: FinishItem) => void
  /** Looks at every finished-but-unreported agent and delivers. On start, on a timer, after finishes. */
  sweep: () => void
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

interface Track {
  sentAt?: number
  resent: number
  forced: number
}

export function createFinishReporter(deps: FinishDeps): FinishReporter {
  const st = deps.setTimeout ?? ((f, ms) => setTimeout(f, ms))
  const ct = deps.clearTimeout ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>))
  const batches = new Map<string, Batch>()
  const tracks = new Map<string, Track>()
  const track = (sig: string): Track => {
    let t = tracks.get(sig)
    if (!t) {
      t = { resent: 0, forced: 0 }
      tracks.set(sig, t)
      if (tracks.size > 500) tracks.delete(tracks.keys().next().value as string)
    }
    return t
  }
  /** Finishes Main was already told (or told the person) this run: not sent twice. Bounded. */
  const sent: string[] = []
  const wasSent = (sig: string): boolean => sent.includes(sig)
  const markSent = (sig: string): void => {
    sent.push(sig)
    if (sent.length > 500) sent.splice(0, sent.length - 500)
  }
  const done = (i: FinishItem & { sig: string }): void => {
    markSent(i.sig)
    try {
      deps.markReported?.(i.chatId, i.sig)
    } catch {
      // the store is gone (quitting)
    }
  }

  function schedule(ws: string, b: Batch, ms: number): void {
    if (b.timer !== undefined) ct(b.timer)
    b.timer = st(() => void flush(ws), Math.max(0, ms))
  }

  function enqueue(item: FinishItem, main: { workspaceId: string; mainChatId: string }): void {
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
  }

  async function flush(ws: string): Promise<void> {
    const b = batches.get(ws)
    if (!b) return
    b.timer = undefined
    // Never talk over Main's own turn or the person's draft: look again shortly (but not for ever).
    if (
      (deps.isGenerating(b.mainChatId) || deps.typing(b.mainChatId)) &&
      deps.now() - b.first < FINISH_HOLD_CAP_MS
    ) {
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
        done(i)
        return false
      }
      return true
    })
    if (!items.length) {
      batches.delete(ws)
      return
    }
    if (deps.mainFailed?.(b.mainChatId) && deps.postPlain) {
      for (const i of items) plain(i, b.mainChatId, 'Main could not answer its last turn')
      batches.delete(ws)
      return
    }
    items.sort((a, c) => a.at - c.at)
    let ok = false
    try {
      const known = !!deps.orderKnown?.(b.mainChatId)
      ok = (await deps.send(b.mainChatId, finishReportText(items, known))).ok !== false
      if (ok && !known) deps.orderKnown?.(b.mainChatId, true)
    } catch {
      ok = false
    }
    if (ok) {
      for (const i of items) {
        // Sent is not reported: it is reported once Main's own reply names the agent (sweep).
        markSent(i.sig)
        track(i.sig).sentAt = deps.now()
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
      for (const i of items) deps.log?.(i.chatId, 'finish report could not be sent; the sweep tries again')
      batches.delete(ws)
      return
    }
    schedule(ws, b, FINISH_HOLD_MS * 2)
  }

  function plain(item: FinishItem & { sig: string }, mainChatId: string, why: string): void {
    deps.log?.(item.chatId, `posting the plain line myself: ${why}`)
    try {
      deps.postPlain?.(mainChatId, plainFinishLine(item))
    } catch {
      // the next sweep tries again: not marked
      return
    }
    done(item)
  }

  return {
    add(item) {
      const main = deps.mainOf(item.chatId)
      if (main) enqueue(item, main)
    },
    sweep() {
      const now = deps.now()
      let list: FinishItem[] = []
      try {
        list = deps.pending?.() ?? []
      } catch {
        return
      }
      for (const it of [...list].sort((a, c) => a.at - c.at)) {
        const main = deps.mainOf(it.chatId)
        if (!main) continue
        const sig = finishSig(it.chatId, it.reply)
        const item = { ...it, sig }
        const t = track(sig)
        if (deps.workingAgain(it.chatId, it.at)) continue
        if (t.sentAt === undefined) {
          // Main may have told the person already (before a restart, or on its own).
          if (alreadyReported(it, deps.mainSaidSince(main.mainChatId, it.at))) {
            done(item)
            continue
          }
          if (batches.get(main.workspaceId)?.items.get(it.chatId)?.sig === sig) continue
          if (now - it.at < FINISH_SAFETY_MS) continue
          if (t.forced >= MAX_FORCED) {
            plain(item, main.mainChatId, 'the report could not be sent')
            continue
          }
          t.forced += 1
          deps.log?.(it.chatId, `finished with no report: sending it (try ${t.forced})`)
          enqueue(it, main)
          continue
        }
        if (deps.mainFailed?.(main.mainChatId) && deps.postPlain) {
          plain(item, main.mainChatId, 'Main could not answer its last turn')
          continue
        }
        // Went out: it is reported when Main's own reply names the agent.
        if (now - t.sentAt < FINISH_VERIFY_MS) continue
        if (deps.isGenerating(main.mainChatId) || deps.typing(main.mainChatId)) continue
        if (alreadyReported(it, deps.mainSaidSince(main.mainChatId, t.sentAt, { assistantOnly: true }))) {
          done(item)
          continue
        }
        if (t.resent >= 1) {
          plain(item, main.mainChatId, 'Main did not tell the person even when asked again')
          continue
        }
        t.resent += 1
        t.sentAt = now
        deps.log?.(it.chatId, 'Main did not tell the person: asking again')
        void deps
          .send(
            main.mainChatId,
            `[Superagent] Reminder: ${it.ticket != null ? `#${it.ticket} ` : ''}"${it.title || 'A session'}" finished and you have not told the person yet. Tell them now in one short message with what it delivered (or what it needs from them), its screenshots inline if it made any.\n\n` +
              finishReportText([it])
          )
          .catch(() => undefined)
      }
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
