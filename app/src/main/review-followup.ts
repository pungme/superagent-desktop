/**
 * Tells each project's Conductor, once and in one message, which failed reviews have something new to look at
 * (rules and words: shared/review-followup.ts). No Electron and no store: everything comes in through the deps.
 */
import { BATCH_EVERY_MS, BATCH_MAX, followText, isNews, type FollowCard, type ReviewTold } from '../shared/review-followup'

/** A Conductor that never pauses hears of them anyway after this long (the message waits behind its turn). */
export const HOLD_MAX_MS = 10 * 60_000

export interface FollowDeps {
  now: () => number
  projects: () => { workspaceId: string; mainChatId: string }[]
  /** The cards that may have news; reads git, so it is asked last. */
  cards: (workspaceId: string) => Promise<FollowCard[]>
  told: (chatId: string) => ReviewTold | null
  setTold: (chatId: string, t: ReviewTold | null) => void
  /** Its turn runs, or the person types to it. */
  busy: (mainChatId: string) => boolean
  /** Its last turn failed (a limit, no network): asking it again would be lost. */
  failed: (mainChatId: string) => boolean
  /** The Mac is loaded: this can wait. */
  loaded: () => boolean
  send: (chatId: string, text: string) => Promise<{ ok: boolean }>
  changed: (workspaceId: string) => void
}

export function createReviewFollower(d: FollowDeps): { sweep: () => Promise<void> } {
  const lastBatch = new Map<string, number>()
  const heldSince = new Map<string, number>()
  /** What the last batch named: taken back when the Conductor's turn on it failed (a limit, no network). */
  const lastSent = new Map<string, string[]>()
  let running = false

  const one = async (p: { workspaceId: string; mainChatId: string }): Promise<void> => {
    const now = d.now()
    const recent = now - (lastBatch.get(p.workspaceId) ?? -Infinity) < BATCH_EVERY_MS
    if (d.failed(p.mainChatId)) {
      if (recent) for (const id of lastSent.get(p.workspaceId) ?? []) d.setTold(id, null)
      lastSent.delete(p.workspaceId)
      return
    }
    if (recent) return
    if (d.busy(p.mainChatId)) {
      if (!heldSince.has(p.workspaceId)) heldSince.set(p.workspaceId, now)
      if (now - heldSince.get(p.workspaceId)! < HOLD_MAX_MS) return
    } else heldSince.delete(p.workspaceId)
    const due = (await d.cards(p.workspaceId)).filter((c) => isNews(c, d.told(c.chatId), now)).slice(0, BATCH_MAX)
    if (!due.length) return
    lastBatch.set(p.workspaceId, now)
    if (!(await d.send(p.mainChatId, followText(due))).ok) return // nothing kept: the next batch has them again
    heldSince.delete(p.workspaceId)
    for (const c of due)
      d.setTold(c.chatId, { reviewer: c.reviewer, at: now, checks: c.checks, landed: c.landed, head: c.kind === 'unsent' ? '' : c.head })
    lastSent.set(p.workspaceId, due.map((c) => c.chatId))
    d.changed(p.workspaceId)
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
    }
  }
}
