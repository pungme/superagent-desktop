import { digestPush, digestSig, type DigestPush, type Moment } from '../../shared/push-digest'

/**
 * The per-project ledger behind the phone's pushes (rules in shared/push-digest.ts).
 *
 * Each project keeps what the person has not seen yet: one moment per chat (its newest), until the
 * person answers in that chat or opens the phone. A moment waits GATHER_MS so a burst of finishes is one push, and a project is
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
  /** The phone is open: it sees everything live, so what waited is seen. */
  seen(): void
  /** For tests and diagnostics. */
  pending(workspaceId: string): Moment[]
}

export function createPushDigest(deps: {
  /**
   * Sends the push; `said` are the moments it carries for the first time. Returns true only when a
   * phone got it (handed to the relay for at least one phone); anything else leaves the ledger as
   * it was.
   */
  send: (workspaceId: string, push: DigestPush, said: Moment[]) => boolean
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
  /** Moments a push already said: later pushes only count the open questions among them. */
  const pushed = new WeakSet<Moment>()
  /**
   * What each project's pushes already said (kind and words), so a Conductor raising the same
   * question again in a later turn does not buzz again (2026-12-20 replay: one opencrew question
   * four times). Kept through the person's messages (one Conductor chat holds many questions, so a
   * message there says nothing about which one was answered); forgotten after MAX_AGE_MS.
   */
  const said = new Map<string, Map<string, { at: number; chatId: string; about?: string }[]>>()
  const sayKey = (m: Moment): string =>
    `${m.kind}|${m.line
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()}`
  /** Two agents that ask the same words ("Merge it?") ask two questions; an agent and its Conductor's copy one. */
  const twoAgents = (a: Pick<Moment, 'chatId' | 'about'>, b: Pick<Moment, 'chatId' | 'about'>): boolean =>
    a.chatId !== b.chatId && !!a.about && !!b.about
  const saidBefore = (ws: string, m: Moment): boolean => {
    const all = said.get(ws)?.get(sayKey(m)) ?? []
    return all.some((s) => now() - s.at <= MAX_AGE_MS && !twoAgents(s, m))
  }

  const live = (ws: string): Moment[] => {
    const l = ledgers.get(ws)
    if (!l) return []
    const t = now()
    for (const [id, m] of l) if (t - m.at > MAX_AGE_MS) l.delete(id)
    return [...l.values()]
  }

  /** The moments a push said: from now on they are counted, never said again. */
  const markSaid = (ws: string, moments: Moment[]): void => {
    for (const m of moments) {
      pushed.add(m)
      let w = said.get(ws)
      if (!w) said.set(ws, (w = new Map()))
      const k = sayKey(m)
      const others = (w.get(k) ?? []).filter((s) => s.chatId !== m.chatId && now() - s.at <= MAX_AGE_MS)
      w.set(k, [...others, { at: now(), chatId: m.chatId, about: m.about }])
    }
  }

  const flush = (ws: string): void => {
    timers.delete(ws)
    const all = live(ws)
    const fresh = all.filter((m) => !pushed.has(m))
    const earlier = all.filter((m) => pushed.has(m) && m.kind === 'ask').length
    const push = digestPush(fresh, earlier)
    if (!push) return
    const sig = digestSig(push)
    // Word for word the push a phone already got: a real duplicate, nothing to send.
    if (sig === lastSig.get(ws)) {
      markSaid(ws, fresh)
      return
    }
    // Nothing is counted as said until a phone got it: a push that could not go out (no phone to
    // send to, no key) leaves its moments fresh, so the next push still says them.
    if (deps.send(ws, push, fresh) !== true) return
    markSaid(ws, fresh)
    lastSig.set(ws, sig)
    lastAt.set(ws, now())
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
      // The same question already waits from another chat (an agent's own and its Conductor's copy):
      // one line in the push, and one question to answer.
      if (m.kind === 'ask')
        for (const o of l.values())
          if (o.chatId !== m.chatId && sayKey(o) === sayKey(m) && !twoAgents(o, m)) return
      l.set(m.chatId, m)
      // Already said: it stays in the ledger (counted as an open question), but is no news.
      if (saidBefore(ws, m)) {
        pushed.add(m)
        return
      }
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
      // Everything: open questions wait on the phone's own lists, and a question repeated at the
      // top of every later push buried what was new (2026-12-19 replay: one opencrew question led
      // every push for hours).
      for (const [ws, l] of ledgers) {
        l.clear()
        lastSig.delete(ws)
        cancel(ws)
      }
    },
    pending(ws) {
      return live(ws)
    }
  }
}

/**
 * The digest's send, as companion/index.ts wires it: hand the push to the phones, and only when a
 * phone got it, mark each agent notice it carried as delivered (push-intent.ts repeat check).
 */
export function digestSender(deps: {
  notify: (workspaceId: string, push: DigestPush) => boolean
  delivered: (chatId: string, text: string) => void
}): (workspaceId: string, push: DigestPush, said: Moment[]) => boolean {
  return (workspaceId, push, said) => {
    const sent = deps.notify(workspaceId, push) === true
    if (sent) for (const m of said) if (m.kind === 'report') deps.delivered(m.chatId, m.line)
    return sent
  }
}
