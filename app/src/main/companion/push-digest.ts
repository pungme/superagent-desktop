import { digestPush, digestSig, type DigestPush, type Moment } from '../../shared/push-digest'

/**
 * The per-project ledger behind the phone's pushes (rules in shared/push-digest.ts).
 *
 * Each project keeps what the person has not seen yet: one moment per chat (its newest), until the
 * person answers in that chat or opens the phone (which clears the reports; open questions stay
 * until answered). A moment waits GATHER_MS so a burst of finishes is one push, and a project is
 * not pushed again within MIN_GAP_MS of its last push (the next one says everything so far and
 * replaces it on the lock screen: one collapse id per project).
 */

/** A burst of turn ends in one project within this window is one push. */
export const GATHER_MS = 6_000
/** At most one push per project in this time; what comes in between rides on the next one. */
export const MIN_GAP_MS = 45_000
/** A question nobody answered in this long is old news: it no longer rides on new pushes. */
export const MAX_AGE_MS = 6 * 60 * 60_000

export interface PushDigest {
  note(workspaceId: string, m: Moment): void
  /** The person wrote in this chat: what it asked or said is answered. */
  answered(chatId: string): void
  /** The phone is open: it sees everything live, so reports are seen. */
  seen(): void
  /** For tests and diagnostics. */
  pending(workspaceId: string): Moment[]
}

export function createPushDigest(deps: {
  send: (workspaceId: string, push: DigestPush) => void
  now?: () => number
  setTimer?: (fn: () => void, ms: number) => unknown
  clearTimer?: (t: unknown) => void
  gatherMs?: number
  minGapMs?: number
}): PushDigest {
  const now = deps.now ?? Date.now
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = deps.clearTimer ?? ((t) => clearTimeout(t as ReturnType<typeof setTimeout>))
  const gather = deps.gatherMs ?? GATHER_MS
  const gap = deps.minGapMs ?? MIN_GAP_MS
  const ledgers = new Map<string, Map<string, Moment>>()
  const timers = new Map<string, unknown>()
  const lastAt = new Map<string, number>()
  const lastSig = new Map<string, string>()

  const live = (ws: string): Moment[] => {
    const l = ledgers.get(ws)
    if (!l) return []
    const t = now()
    for (const [id, m] of l) if (t - m.at > MAX_AGE_MS) l.delete(id)
    return [...l.values()]
  }

  const flush = (ws: string): void => {
    timers.delete(ws)
    const push = digestPush(live(ws))
    if (!push) return
    const sig = digestSig(push)
    if (sig === lastSig.get(ws)) return
    lastSig.set(ws, sig)
    lastAt.set(ws, now())
    deps.send(ws, push)
  }

  const cancel = (ws: string): void => {
    const t = timers.get(ws)
    if (t !== undefined) clearTimer(t)
    timers.delete(ws)
  }

  return {
    note(ws, m) {
      let l = ledgers.get(ws)
      if (!l) ledgers.set(ws, (l = new Map()))
      l.set(m.chatId, m)
      if (timers.has(ws)) return
      const since = lastAt.get(ws)
      const wait = Math.max(gather, since === undefined ? 0 : since + gap - now())
      timers.set(
        ws,
        setTimer(() => flush(ws), wait)
      )
    },
    answered(chatId) {
      for (const [ws, l] of ledgers) {
        if (!l.delete(chatId)) continue
        lastSig.delete(ws)
        if (!l.size) cancel(ws)
      }
    },
    seen() {
      for (const [ws, l] of ledgers) {
        for (const [id, m] of l) if (m.kind === 'report') l.delete(id)
        lastSig.delete(ws)
        if (!l.size) cancel(ws)
      }
    },
    pending(ws) {
      return live(ws)
    }
  }
}
