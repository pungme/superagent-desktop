/**
 * The requests this window has, brought up to date with what main says waits (`guardrail:pending`). A window
 * that was loaded anew starts empty, and what was asked before it is still waiting; while the answer to
 * "what waits?" is on its way, requests come, and others are answered or run out. Pure.
 */
interface Asked {
  requestId: string
  expiresAt?: number
}

/**
 * `now` is what the window has (from the events), `waiting` what main listed, `ended` the ids this window saw
 * end: main's list may have been made before that, so an ended one never comes back by it. What the events
 * brought wins over the list; the list's come first, they were asked earlier. The same array when nothing is new.
 */
export function withWaiting<T extends Asked>(now: T[], waiting: readonly T[], ended: ReadonlySet<string>, at: number): T[] {
  const have = new Set(now.map((a) => a.requestId))
  const more = waiting.filter(
    (a) => !have.has(a.requestId) && !ended.has(a.requestId) && (a.expiresAt === undefined || a.expiresAt > at)
  )
  return more.length ? [...more, ...now] : now
}
