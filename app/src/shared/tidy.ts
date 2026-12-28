/**
 * When a Conductor makes room in its conversation by itself (2026-12-28, "The agent is hanging again"). Left
 * alone the CLI does it at about 370k tokens, in the middle of a turn, and everything the person writes waits
 * one to three minutes. So it is done earlier, between two turns, while the person is quiet; and what
 * they write meanwhile ends it: there is room left, so it can be done later.
 */

/** The CLI makes room on its own shortly before this (measured: 362k to 376k). */
export const ROOM_MAX = 400_000
/** From here a quiet moment is used. */
export const TIDY_FROM = 0.7
/** From here the next one is on its way anyway: a shorter quiet is enough, and it is not ended for a message. */
export const TIDY_SOON = 0.85
export const QUIET_MS = 3 * 60_000
export const QUIET_SOON_MS = 45_000
/** Between two turns, not in the breath between a turn and its next message. */
export const TURN_OVER_MS = 5000
/** No agent has reported for this long: reports come in bursts, and each would wait behind it. */
export const NEWS_MS = 60_000
/** After one: not again right away. After each one in a row that made no room, longer. */
export const AGAIN_MS = [5 * 60_000, 15 * 60_000, 30 * 60_000]
/** This many in a row made no room: no more until a turn has ended since. */
export const MAX_TRIES = 3

export interface TidyLook {
  /** Tokens in the conversation; 0: not known. */
  tokens: number
  /** The model's window, when known. */
  window?: number
  now: number
  turnEndAt: number
  /** The person's last message; 0: none in this run. */
  personAt: number
  /** The last message that was not the person's (an agent's report, a notice). */
  newsAt?: number
  /** The last one, and how many in a row up to it made no room, whatever ended them. */
  triedAt?: number
  failed?: number
  /** Another quiet than QUIET_MS (a test run). */
  quietMs?: number
}

const share = (o: { tokens: number; window?: number }): number => o.tokens / Math.min(o.window ?? ROOM_MAX, ROOM_MAX)

export function tidyDue(o: TidyLook): boolean {
  const full = share(o)
  if (full < TIDY_FROM || !o.turnEndAt || o.now - o.turnEndAt < Math.min(TURN_OVER_MS, o.quietMs ?? TURN_OVER_MS)) return false
  const soon = full >= TIDY_SOON
  if (o.triedAt) {
    const failed = o.failed ?? 0
    if (o.now - o.triedAt < AGAIN_MS[Math.min(Math.max(failed, 1), AGAIN_MS.length) - 1]) return false
    if (failed >= MAX_TRIES && o.turnEndAt <= o.triedAt) return false
  }
  if (!soon && o.newsAt && o.now - o.newsAt < Math.min(NEWS_MS, o.quietMs ?? NEWS_MS)) return false
  return o.now - o.personAt >= (o.quietMs ?? (soon ? QUIET_SOON_MS : QUIET_MS))
}

/** It made room: it is over, not merely ended. */
export const madeRoom = (o: { tokens: number; window?: number }): boolean => share(o) < TIDY_FROM

/** There is room for their message and its answer: the compaction gives way. */
export const givesWay = (o: { tokens: number; window?: number }): boolean => share(o) < TIDY_SOON

/** What the chat says on the phone too while a message waits for it: an older app shows it as a line. */
export function tidyingLine(since: number, clock = (t: number): string => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })): string {
  return `Tidying up its memory, your message is next. This takes one to three minutes (since ${clock(since)}).`
}
