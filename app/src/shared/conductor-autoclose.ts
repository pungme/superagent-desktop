/**
 * When a done-done agent closes by itself (2026-12-01, the person: "when something is done done it
 * closes"). Pure; main/conductor-tools.ts reads the facts and closes.
 *
 * Only an agent that is Done by the strict rule (its own clean DONE report, nothing running, nothing
 * sent to it since, no question open) AND whose work is known to be on main. Never instantly: only
 * after the person has seen its report (opened the agent, or saw the Conductor's report in Main's
 * chat), or 24 h after it finished at the latest. Never a state set by hand, never a reviewer. A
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
  /** A reviewer's row (its verdict is routed, not closed here). */
  reviewer: boolean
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
}

export type AutoClose = { close: true; why: string } | { close: false; why: string }

export function autoCloseDecision(f: AutoCloseFacts): AutoClose {
  if (f.state !== 'done') return { close: false, why: `not done (${f.state})` }
  if (f.handMark) return { close: false, why: 'state set by hand' }
  if (f.reviewer) return { close: false, why: 'a reviewer' }
  if (!f.shipKnown) return { close: false, why: 'git not read yet' }
  if (f.unmerged > 0) return { close: false, why: 'commits not on main' }
  const grace = f.grace ?? AUTO_CLOSE_GRACE_MS
  if (f.now - f.doneAt < grace) return { close: false, why: 'just finished' }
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
}): string {
  const name = [o.ticket != null ? `#${o.ticket}` : '', o.title.trim().slice(0, 60)]
    .filter(Boolean)
    .join(' ')
  return `Closed ${name || 'an agent'} (done${o.shipped ? `, ${o.shipped}` : ''}). A follow-up reopens it.`
}
