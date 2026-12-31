/**
 * When a Conductor makes room in its conversation by itself (2026-12-28, "The agent is hanging again"). Left
 * alone the CLI does it at about 370k tokens, in the middle of a turn, and everything the person writes waits
 * one to three minutes. So it is done earlier, between two turns, while the person is quiet; and what
 * they write meanwhile ends it: there is room left, so it can be done later.
 */

/**
 * The most a Conductor carries (2026-12-29, "i cant use the app anymore"). It needs what is going on now, not
 * the whole history: the board, the agents and its notes reach it anyway. A request that sent 240k to 370k
 * tokens anew took one to twenty-six minutes to begin, or never did; one of 110k began in six seconds. Its
 * compactions at 370k took five to seventeen minutes each. Not lower: right after one it carries about 90k.
 * The CLI is told this window (CLAUDE_CODE_AUTO_COMPACT_WINDOW) and compacts on its own shortly before it.
 */
export const ROOM_MAX = 250_000
/**
 * From here a quiet moment is used. 0.6 until 2026-12-31 ("the conductor compacts too often"): right after one a
 * Conductor held 97k to 117k, so 150k left a third of the room and most began at 150k to 160k. Over 72 recorded
 * ones the time did not grow with the size between 150k and 212k (40 to 190 s all along). But a later start leaves
 * less room for the next turn, and the CLI's own in the middle of one is what a person waits behind. The same
 * made-up 41 hours (main/conductor-room.test.ts), compactions in all / of those in the middle of a turn:
 *   before 135 / 49 · 60% 120 / 28 · 65% 108 / 31 · 70% 102 / 43
 *   twice the work a turn: before 221 / 110 · 60% 197 / 96 · 65% 188 / 100 · 70% 181 / 96
 */
export const TIDY_FROM = 0.65
/** From here the next one is on its way anyway: a shorter quiet is enough, and it is not ended for a message. */
export const TIDY_SOON = 0.8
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

/**
 * What every compaction of a Conductor is told (2026-12-29). Over 245 recorded ones the time went with the
 * length of the summary, not with how full it was: 16 KB took 45 s, 39 KB 110 s, 99 KB 255 s, and each
 * summary carried the one before along, so they only grew. What Superagent says again with the next message
 * need not be written; what only this conversation has must be.
 */
export const COMPACT_NOTE = `This is a Conductor's conversation. Superagent keeps the agent list, open promises, decisions, saved memory and to-dos in its own store and sends them again, whole, with the next message. So write a SHORT summary: about 1,500 to 2,500 words, longer only when the list of what must stay needs it.

MUST STAY, never dropped or softened to save space:
1. The person's own words, quoted exactly, for every request, complaint, question or answer that is not completely dealt with, and for every standing wish. When unsure whether it is dealt with, keep it.
2. Every open question: what was asked, of whom, and what waits on it. A question the person has not answered stays unanswered; never write an answer for them.
3. Every go the person gave and exactly what it covers, whether it is used up, and every "no", "not yet" or "stop".
4. Every safety rule and limit on what you may do (releases, deletions, mail, money, credentials, live data, other people's work), word for word, each once.
5. Decisions or facts of this conversation that were not saved with conductor_remember.
6. What you were doing at this moment, for whom, and the very next step; per agent still at work one line: name, task, what you last told it.

LEAVE OUT: [Conductor state] blocks and copies of the lists in them; Superagent's notices and agents' reports as messages (only what still matters from them, in a line); work that is finished and that the person was told about (one line each at most); tool output, code and file contents; anything said twice. An earlier summary is not copied along: keep from it only what the list above asks for. Messages marked [Superagent] or [Conductor] are not the person's words.
`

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
