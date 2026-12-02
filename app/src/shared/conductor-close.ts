/**
 * When the Conductor may close a finished agent (2026-12-01, the person, after Main closed #228 and
 * seven other finished agents right after posting their reports: "why is #228 closed? this is
 * exactly the problem i asked you to fix… why does it close by itself?"). A Done or Ready to check
 * agent is closed by Superagent itself once the person has SEEN its report (conductor-autoclose.ts),
 * or by Main only on the person's own word. Pure: main reads the facts.
 *
 * Seen = the person opened the agent's chat, kept its card expanded for a few seconds, answered or
 * wrote to it, wrote to Main about it after its report, or looked at Main within ten minutes of its
 * report landing there (the phone reports the same through `conductor.seen`). Stored per agent (`chats.conductorSeenAt`).
 */
import type { AgentState } from './conductor-state'

/** A close request in the person's latest message counts for this long. */
export const CLOSE_ASK_WINDOW_MS = 10 * 60_000
/**
 * Looking at Main counts as seeing an agent's finish report only shortly after the report was posted
 * there (it opens at the newest message): opening Main hours later shows other things, and counting it
 * let the real-data run close #200 on the strength of a report posted hours before.
 */
export const MAIN_SEEN_WINDOW_MS = 10 * 60_000
/** A card kept expanded this long counts as read. */
export const EXPANDED_SEEN_MS = 3_000

const NEGATED =
  /\b(?:do not|don't|dont|never|without|must not|no need to|not to|stop)\b[^.\n;]*\bclos(?:e|ing)\b|\bnot\s+(?:close|clean)\b/gi

/**
 * Does this message of the person ask for agents to be closed or cleaned up? "close it", "close
 * #228", "close and delete the finished ones", "clean up", "tidy the done agents". A question about a
 * close that already happened ("why is #228 closed?", "why does it close by itself") is not one.
 */
export function personAsksToClose(text: string): boolean {
  const t = (text ?? '').replace(NEGATED, ' . ')
  if (!t.trim()) return false
  if (/^\s*(?:why|how come|what|who|when|did|does|is|are)\b[^.\n]*\?/i.test(t)) return false
  return (
    /\b(?:clean\s*up|clean\s+(?:the\s+)?(?:finished|done|closed|old)|tidy(?:\s+up)?|wrap\s+up\s+the\s+(?:finished|done))\b/i.test(
      t
    ) ||
    /\b(?:close|dismiss|archive|get rid of)\b(?!d\b)[^.\n?]{0,40}?(?:\b(?:it|them|those|these|that|this|all|every|finished|done|agents?|sessions?|the rest|everything|[A-Z][A-Z0-9]{1,9}-\d+)\b|#\d+)/i.test(
      t
    )
  )
}

/**
 * The latest time the person looked at Main that counts as seeing an agent's finish report: within
 * `MAIN_SEEN_WINDOW_MS` after the report was there (`reportedAt`, else a minute and a half after the
 * agent finished, when the sweep posts it), never before it, never hours later. Null when none does.
 */
export function mainSeenCounts(
  looks: number[],
  finishedAt: number,
  reportedAt: number | null
): number | null {
  const lower = (reportedAt ?? finishedAt + 90_000) + 3_000
  const hits = looks.filter((t) => t >= lower && t <= lower + MAIN_SEEN_WINDOW_MS)
  return hits.length ? Math.max(...hits) : null
}

export interface CloseFacts {
  state: AgentState
  /** When its latest report was written (ms). */
  finishedAt: number | null
  /** When the person last looked at the agent (ms), from every source above. */
  seenAt: number | null
  /** The person's latest message in Main asks to close or clean up, and is recent. */
  personAskedClose: boolean
}

/** Whether Main may close this agent now; the refusal says why in words Main can pass on. */
export function mayCloseNow(
  f: CloseFacts,
  label: string
): { ok: true } | { ok: false; why: string } {
  if (f.state !== 'done' && f.state !== 'ready') return { ok: true }
  if (f.personAskedClose) return { ok: true }
  if (f.finishedAt == null || (f.seenAt != null && f.seenAt >= f.finishedAt)) return { ok: true }
  return {
    ok: false,
    why:
      `Not closed: the person hasn't seen ${label}'s report yet. It closes by itself once they have ` +
      `(or after 24 h). Close it yourself only when the person asks you to ("close it", "clean up").`
  }
}

/**
 * The Conductor relayed an agent's report in its own chat and the person wrote after it: that is the
 * report seen (2026-12-02: ten finished agents refused to close, "the person hasn't seen #N's
 * report", although the person had answered below each of them). Returns the time of the first
 * message of the person after the newest relay at or after `finishedAt`, or null.
 */
export function relayedAndAnswered(
  relays: number[],
  personMessages: number[],
  finishedAt: number
): number | null {
  const relay = Math.max(0, ...relays.filter((t) => t >= finishedAt))
  if (!relay) return null
  const after = personMessages.filter((t) => t > relay)
  return after.length ? Math.min(...after) : null
}
