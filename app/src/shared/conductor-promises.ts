/**
 * Follow-through: what the Conductor told the person it would do later, or asked a session to
 * produce, kept in its memory (kind "promise", key "promise: …") until it is done. Re-read on every
 * message and whenever the session it waits on finishes, so the loop closes without being asked.
 * Pure helpers shared by main and tests.
 */
export const PROMISE_KEY = 'promise: '
/** A promise with no progress for this long is surfaced to the person instead of sitting there. */
export const STALE_AFTER_MS = 12 * 3_600_000

export interface Promise_ {
  key: string
  what: string
  /** "#101" (a session's number), a session's chat id, or free words ("both agents"). */
  waitingOn: string
  doneWhen: string
  /** Last time it was made or updated (progress resets it). */
  updatedAt: number
}

export function promiseKey(what: string): string {
  return `${PROMISE_KEY}${what.replace(/\s+/g, ' ').trim().slice(0, 80)}`
}

export function formatPromise(p: { what: string; waitingOn: string; doneWhen: string }): string {
  return `What: ${p.what.trim()}\nWaiting on: ${p.waitingOn.trim() || 'nothing but me'}\nDone when: ${p.doneWhen.trim()}`
}

export function parsePromise(entry: { key: string; text: string; updatedAt: number }): Promise_ {
  const field = (name: string): string =>
    new RegExp(`^${name}: (.*)$`, 'm').exec(entry.text)?.[1].trim() ?? ''
  return {
    key: entry.key,
    what: field('What') || entry.key.slice(PROMISE_KEY.length),
    waitingOn: field('Waiting on'),
    doneWhen: field('Done when'),
    updatedAt: entry.updatedAt
  }
}

export const isStale = (p: Promise_, now = Date.now()): boolean =>
  now - p.updatedAt > STALE_AFTER_MS

/** The promises that wait on this session (by its #number or its chat id). */
export function promisesWaitingOn(
  list: Promise_[],
  session: { ticket: number | null; chatId: string }
): Promise_[] {
  return list.filter((p) => {
    const w = p.waitingOn.toLowerCase()
    return (
      (session.ticket != null && new RegExp(`#${session.ticket}\\b`).test(w)) ||
      w.includes(session.chatId.slice(0, 8).toLowerCase())
    )
  })
}

function age(ms: number): string {
  const h = Math.floor(ms / 3_600_000)
  return h < 1
    ? `${Math.max(1, Math.floor(ms / 60_000))} min`
    : h < 48
      ? `${h} h`
      : `${Math.floor(h / 24)} days`
}

/** The lines for the state block: each open promise, and what to do about a stale one. */
export function describePromises(list: Promise_[], now = Date.now()): string {
  if (!list.length) return ''
  const lines = list.map(
    (p) =>
      `- ${p.what} (waiting on: ${p.waitingOn || 'nothing but you'}; done when: ${p.doneWhen}; ${age(now - p.updatedAt)} old${isStale(p, now) ? ', STALE' : ''})`
  )
  const stale = list.some((p) => isStale(p, now))
  return (
    `Open promises (what you told the person you would do or asked a session to produce). Check each one against reality now; if it is fulfilled, do the follow-up at once, tell the person, and close it with conductor_close_promise:\n${lines.join('\n')}` +
    (stale
      ? '\nA STALE promise has had no progress for a long time: tell the person its status in one line now (and what you will do), do not drop it silently.'
      : '')
  )
}
