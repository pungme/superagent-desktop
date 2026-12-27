/**
 * When a done-done agent closes by itself (2026-12-01, the person: "when something is done done it
 * closes"). Pure; main/conductor-tools.ts reads the facts and closes.
 *
 * Only an agent that is Done by the strict rule (its own clean DONE report, nothing running, nothing
 * sent to it since, no question open) AND whose work is known to be on main. Never instantly: only
 * after the person has seen its report (opened the agent, or saw the Conductor's report in Main's
 * chat), or 24 h after it finished at the latest. Never a state set by hand. A reviewer (rules v10) closes once its verdict was seen, at once when the change it reviewed landed or a newer review replaced it. A
 * closed agent comes back with any follow-up (conductor_send reopens it; so does the person writing
 * to it).
 */
import type { AgentState } from './conductor-state'

/** At the latest, a done-done agent closes this long after it finished. */
export const AUTO_CLOSE_AFTER_MS = 24 * 60 * 60_000
/** It never closes sooner than this after it finished, or after it was seen. */
export const AUTO_CLOSE_GRACE_MS = 2 * 60_000

export interface AutoCloseFacts {
  now: number
  /** Its state as every surface shows it (agentStatus). */
  state: AgentState
  /** Set by the person or the Conductor by hand. */
  handMark: boolean
  /** A reviewer's row: its job is the verdict, so it closes once that is seen, landed or superseded. */
  reviewer: boolean
  /**
   * For a reviewer: why what it reviewed no longer needs it ("it landed", "its author is closed",
   * "a newer review replaced it"). Closes it at once, with no wait for a look.
   */
  reviewedGone?: string
  /** Its git facts are known (ship-facts.ts) and how many commits are not on main. */
  shipKnown: boolean
  unmerged: number
  /** When its last report was written. */
  doneAt: number
  /** When the Conductor's report of this finish reached Main's chat (null: not reported). */
  reportedAt: number | null
  /** When the person last looked at the agent's own chat. */
  agentSeenAt: number | null
  /** When the person last looked at Main's chat (or wrote to it). */
  mainSeenAt: number | null
  /** Test runs only: a shorter grace (COVE_E2E_AUTOCLOSE_GRACE). */
  grace?: number
  /**
   * 2026-12-13 ("conductor should be more proactive", the person's 9th ask in 42 minutes): a Done agent whose
   * work is on main with nothing open closes after the grace, without waiting for the person to open its
   * report (a follow-up reopens it). Never with commits off main (checked above), a hand mark, a question or work.
   */
  eager?: boolean
}

export type AutoClose = { close: true; why: string } | { close: false; why: string }

export function autoCloseDecision(f: AutoCloseFacts): AutoClose {
  if (f.state !== 'done') return { close: false, why: `not done (${f.state})` }
  if (f.handMark) return { close: false, why: 'state set by hand' }
  if (f.reviewer) {
    // Its branch is a scratch copy: nothing of it has to be on main (rules v10).
    if (f.reviewedGone) return { close: true, why: f.reviewedGone }
    const g = f.grace ?? AUTO_CLOSE_GRACE_MS
    if (f.now - f.doneAt < g) return { close: false, why: 'just finished' }
    const seen = (at: number | null): boolean => at != null && at >= f.doneAt && f.now - at >= g
    if (f.eager) return { close: true, why: 'its verdict is in' }
    if (seen(f.agentSeenAt)) return { close: true, why: 'its verdict was seen' }
    if (f.now - f.doneAt >= AUTO_CLOSE_AFTER_MS) return { close: true, why: 'verdict is a day old' }
    return { close: false, why: 'verdict not seen yet' }
  }
  if (!f.shipKnown) return { close: false, why: 'git not read yet' }
  if (f.unmerged > 0) return { close: false, why: 'commits not on main' }
  const grace = f.grace ?? AUTO_CLOSE_GRACE_MS
  if (f.now - f.doneAt < grace) return { close: false, why: 'just finished' }
  if (f.eager) return { close: true, why: 'done, on main, nothing open' }
  const settled = (at: number | null): boolean =>
    at != null && at >= f.doneAt && f.now - at >= grace
  if (settled(f.agentSeenAt)) return { close: true, why: 'you opened it' }
  if (
    f.reportedAt != null &&
    f.mainSeenAt != null &&
    f.mainSeenAt >= f.reportedAt &&
    settled(f.mainSeenAt)
  )
    return { close: true, why: "you saw the Conductor's report" }
  if (f.now - f.doneAt >= AUTO_CLOSE_AFTER_MS) return { close: true, why: 'done for 24 hours' }
  return { close: false, why: 'not seen yet' }
}

/** The quiet line in Main's chat: "Closed #207 Hide account chip (done, in beta.87)". */
export function autoCloseNote(o: {
  ticket: number | null
  title: string
  shipped?: string
  /** A failed review that nothing answered: say so, its red card goes with it. */
  foundProblems?: boolean
}): string {
  const name = [o.ticket != null ? `#${o.ticket}` : '', o.title.trim().slice(0, 60)]
    .filter(Boolean)
    .join(' ')
  return `Closed ${name || 'an agent'} (${o.foundProblems ? 'its review found problems' : `done${o.shipped ? `, ${o.shipped}` : ''}`}). A follow-up reopens it.`
}

/** Several finished reviewers closed at one look, in one line: "Closed 10 finished reviews: #262, #263…". */
export function autoCloseReviewsNote(tickets: (number | null)[], foundProblems: (number | null)[] = []): string {
  const named = tickets
    .filter((t): t is number => t != null)
    .map((t) => `#${t}${foundProblems.includes(t) ? ' (found problems)' : ''}`)
  const list = named.length ? `: ${named.join(', ')}` : ''
  return `Closed ${tickets.length} finished reviews${list}. A follow-up reopens them.`
}
