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
export const CLOSE_ASK_WINDOW_MS = 30 * 60_000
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
    /\b(?:clean\s*up|clean\s+(?:the\s+)?(?:finished|done|closed|old)|tidy(?:\s+up)?|wrap\s+up\s+the\s+(?:finished|done)|mark\s+(?:down|done|as done)\b[^.\n?]{0,30}\b(?:or|and)\s+close)\b/i.test(
      t
    ) ||
    /\b(?:close|dismiss|archive|get rid of|delete|remove|clear)\b(?!d\b)[^.\n?]{0,40}?(?:\b(?:it|them|those|these|that|this|all|every|finished|done|agents?|sessions?|the rest|everything|what|whatever|whichever|anything|any|the ones|old ones|stuff|[A-Z][A-Z0-9]{1,9}-\d+)\b|#\d+)/i.test(
      t
    )
  )
}

/** The person takes a close back: "don't close them", "keep it open", "leave them open". */
export function takesCloseBack(text: string): boolean {
  return (
    new RegExp(NEGATED.source, 'i').test(text) ||
    /\b(?:keep|leave)\s+(?:it|them|those|these|that|this|all|both|the|#\d+)\b[^.\n;?]{0,40}\b(?:open|alone)\b/i.test(text)
  )
}

/**
 * Is a close or clean-up request of the person still standing? Not only their LATEST message: after
 * "check for me and mark down or close whatever" the next thing they wrote was "why is it about a person
 * see the report? this is such a stupid rule" about the very refusal, and that latest message asked
 * nothing, so the refusals went on (2026-12-11, 14 closes). Any of their messages in the last
 * `CLOSE_ASK_WINDOW_MS` that asks counts, unless a later one takes it back ("don't close").
 */
export function closeAskStanding(messages: { text: string; ts: number }[], now: number): boolean {
  const recent = messages.filter((m) => now - m.ts <= CLOSE_ASK_WINDOW_MS)
  for (let i = recent.length - 1; i >= 0; i--) {
    const t = recent[i].text
    if (personAsksToClose(t)) return true
    if (new RegExp(NEGATED.source, 'i').test(t)) return false
  }
  return false
}

/**
 * Main may also hand in the words that ask: they count when they are verbatim in a message the person wrote
 * in the last `CLOSE_ASK_WINDOW_MS` (so a phrasing the pattern above misses never blocks a close the person
 * asked for, and Main cannot invent a permission).
 */
export function quotedByPerson(
  messages: { text: string; ts: number }[],
  quote: string | undefined,
  now: number
): boolean {
  const q = (quote ?? '').trim().toLowerCase().replace(/\s+/g, ' ')
  if (q.length < 4) return false
  return messages.some(
    (m) =>
      now - m.ts <= CLOSE_ASK_WINDOW_MS &&
      m.text.toLowerCase().replace(/\s+/g, ' ').includes(q) &&
      !new RegExp(NEGATED.source, 'i').test(m.text)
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
      `Not closed: ${label} is finished and the person has not seen its report, and they have not asked to close or clean up. ` +
      `Superagent closes it by itself once they have seen it. If their words ask for a close or a clean-up, call conductor_tidy ` +
      `or this again: their ask lifts this check.`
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

/**
 * Do the person's words SAY an agent is finished ("mark it done", "u can move to done then", "it's
 * done")? A question never does, nor "when it's done" / "if it is done" (2026-12-15: "why is it in
 * waiting?" about #268 was taken for "the person confirmed it is finished" and the card went Done
 * before its build had reached review).
 */
export function saysDone(text: string): boolean {
  const t = (text ?? '').replace(/\s+/g, ' ').trim()
  if (!t || /\?/.test(t) || /^(?:why|what|who|how|where|when|is|are|does|did|do|can|could)\b/i.test(t)) return false
  if (/\b(?:when|once|if|until|unless)\b/i.test(t)) return false
  if (/\b(?:do not|don't|dont|never|not|no need to|stop)\b/i.test(t)) return false
  return (
    /\b(?:mark|move|put|set|call)\b.{0,25}\bdone\b/i.test(t) ||
    /\b(?:it'?s|its|is|are|all|now)\s+(?:all\s+)?(?:done|finished)\b/i.test(t) ||
    /\bdone\b.{0,12}\bnow\b/i.test(t)
  )
}

/** The person's own recent words, quoted verbatim, that say the agent is finished. */
export function confirmedDoneByPerson(
  messages: { text: string; ts: number }[],
  quote: string | undefined,
  now: number
): boolean {
  return quotedByPerson(messages, quote, now) && saysDone(quote ?? '')
}
