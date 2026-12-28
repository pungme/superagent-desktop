/**
 * Tells each project's Conductor, once and in one message, which failed reviews have something new to look at
 * (rules and words: shared/review-followup.ts). No Electron and no store: everything comes in through the deps.
 */
import { BATCH_EVERY_MS, BATCH_MAX, followText, isNews, type FollowBatch, type FollowCard, type ReviewTold } from '../shared/review-followup'

/** After a start the app takes up turns that were cut; a message still without its turn's end then was lost. */
export const RESTART_MS = 2 * 60_000

export interface FollowDeps {
  now: () => number
  projects: () => { workspaceId: string; mainChatId: string }[]
  /** The cards that may have news; reads git, so it is asked last. */
  cards: (workspaceId: string) => Promise<FollowCard[]>
  told: (chatId: string) => ReviewTold | null
  setTold: (chatId: string, t: ReviewTold | null) => void
  /** The last message to it, kept over a restart; without these only as long as this follower lives. */
  batch?: (workspaceId: string) => FollowBatch | null
  setBatch?: (workspaceId: string, b: FollowBatch) => void
  /** Its turn runs, or the person types to it: never cut in, however long that takes. */
  busy: (mainChatId: string) => boolean
  /** Its last turn failed (a limit, no network): asking it again would be lost. */
  failed: (mainChatId: string) => boolean
  /** The Mac is loaded: this can wait. */
  loaded: () => boolean
  /** `mayGo` is asked again at the moment of delivery. */
  send: (chatId: string, text: string, mayGo: () => boolean) => Promise<{ ok: boolean }>
  changed: (workspaceId: string) => void
  /** Start the one more review of a card whose review named no finding; false: the Conductor is asked to. */
  reviewAgain?: (workspaceId: string, card: FollowCard) => Promise<boolean>
}

export interface ReviewFollower {
  sweep: () => Promise<void>
  /** A Conductor's turn ended: well, or on a limit or an error. */
  ended: (mainChatId: string, ok: boolean) => void
}

export function createReviewFollower(d: FollowDeps): ReviewFollower {
  const mine = new Map<string, FollowBatch>()
  const started = d.now()
  const batchOf = (ws: string): FollowBatch | null => (d.batch ? d.batch(ws) : (mine.get(ws) ?? null))
  const setBatch = (ws: string, b: FollowBatch): void => {
    mine.set(ws, b)
    d.setBatch?.(ws, b)
  }
  let running = false
  /** When a review was last tried per project: one that cannot start is not tried at every look. */
  const tried = new Map<string, number>()

  /** Its turn is over. When it did not end well, its cards were never told. */
  const settle = (ws: string, b: FollowBatch, ok: boolean): void => {
    if (!ok) for (const id of b.cards) if (d.told(id)?.at === b.at) d.setTold(id, null)
    setBatch(ws, { ...b, pending: false })
    if (!ok) d.changed(ws)
  }

  const one = async (p: { workspaceId: string; mainChatId: string }): Promise<void> => {
    const { workspaceId: ws, mainChatId: main } = p
    const now = d.now()
    const last = batchOf(ws)
    const recent = !!last && now >= last.at && now - last.at < BATCH_EVERY_MS
    const failed = d.failed(main)
    if (last?.pending) {
      // From before a restart: nobody saw how that turn ended, so it did not.
      const lost = !mine.has(ws) && now - started >= RESTART_MS && !d.busy(main)
      if (failed || lost) settle(ws, last, false)
      else if (mine.has(ws) && !recent && !d.busy(main)) settle(ws, last, true)
      else return
    }
    if (failed || recent || d.busy(main)) return
    const all = await d.cards(ws)
    const news = all.filter((c) => isNews(c, d.told(c.chatId), now))
    // Whatever the Conductor was told before: this review never started (#517 was told about by the version before).
    const own = all.find((c) => c.nothingListed && c.kind === 'rereview')
    const start = own && d.reviewAgain && now - (tried.get(ws) ?? -BATCH_EVERY_MS) >= BATCH_EVERY_MS ? own : undefined
    // Reviews past the cap run one at a time: the next is named when that one is done.
    const again = own ?? news.find((c) => c.kind === 'rereview')
    let due = news.filter((c) => c.kind !== 'rereview' || c === again).slice(0, BATCH_MAX)
    if (!due.length && !start) return
    let heldBack = false
    const mayGo = (): boolean => !(heldBack = d.busy(main) || d.loaded())
    if (!mayGo()) return
    const tell = (c: FollowCard): void =>
      d.setTold(c.chatId, {
        reviewer: c.reviewer,
        at: now,
        checks: c.checks,
        landed: c.landed,
        head: c.kind === 'unsent' || c.kind === 'undone' ? '' : c.head,
        ...(c.answer ? { answer: c.answer } : {})
      })
    // Nothing for the Conductor to look at or decide: the review starts without it, and its verdict goes there.
    if (start) {
      tried.set(ws, now)
      if (await d.reviewAgain!(ws, start).catch(() => false)) {
        tell(start)
        d.changed(ws)
        due = due.filter((c) => c !== start)
      }
      if (!due.length || !mayGo()) return
    }
    const batch: FollowBatch = { at: now, pending: true, cards: due.map((c) => c.chatId), reviews: due.map((c) => c.review) }
    // Kept before it goes: whatever happens from here on, it is known that it was on its way.
    setBatch(ws, batch)
    due.forEach(tell)
    if (!(await d.send(main, followText(due), mayGo).catch(() => ({ ok: false }))).ok) {
      settle(ws, batch, false)
      // The next batch has them again; the next look when it only made way for somebody.
      if (heldBack) setBatch(ws, { ...batch, pending: false, at: last?.at ?? 0 })
    } else d.changed(ws)
  }

  return {
    async sweep() {
      if (running || d.loaded()) return
      running = true
      try {
        for (const p of d.projects()) await one(p).catch(() => undefined)
      } finally {
        running = false
      }
    },
    ended(mainChatId, ok) {
      const p = d.projects().find((x) => x.mainChatId === mainChatId)
      const b = p && batchOf(p.workspaceId)
      if (b?.pending) settle(p!.workspaceId, b, ok)
    }
  }
}
