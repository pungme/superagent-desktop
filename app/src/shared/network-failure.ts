/**
 * A turn that failed because the Mac could not reach the network (2026-12-11, #243's mail send:
 * "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)" three times
 * over two hours). That is an outage, not a stall: nothing the agent did was wrong, so resuming
 * it must not use up the stall caps, and it must be tried again once the network is back.
 */
const NETWORK_FAILURE =
  /can'?t reach the api server|\b(?:ENOTFOUND|EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ESOCKETTIMEDOUT)\b|getaddrinfo|fetch failed|check your internet|no response from api|stream idle: no bytes|connection dropped \(/i

/** The connection was taken and then nothing came: each of these has already waited minutes (2026-12-29). */
const SILENT_FAILURE = /no response from api|stream idle: no bytes|no data arrived for/i
export const isSilentFailure = (text: unknown): boolean => typeof text === 'string' && text.length <= 1200 && SILENT_FAILURE.test(text)

/** A short reply that is the CLI's network error line (a long report that mentions a timeout is not). */
export function isNetworkFailure(text: string | null | undefined): boolean {
  const t = (text ?? '').trim()
  // The CLI's own line may carry a paragraph of advice behind it.
  if (!t || t.length > (/^API Error:/i.test(t) ? 1200 : 400)) return false
  return NETWORK_FAILURE.test(t) || isSilentFailure(t)
}

/** Seconds between tries while the network is down: 2, 4, 8, then every 10 minutes. */
export function networkRetryMs(tries: number): number {
  return Math.min(10 * 60_000, 120_000 * 2 ** Math.max(0, tries))
}
/** How long after the outage began an agent is still brought back by itself. */
export const NETWORK_WINDOW_MS = 12 * 3_600_000

export const NO_INTERNET_NOTE = "No internet. I'll retry when you're back online."
/** Only what is true now: a line of its own says that it was renewed or moved, or the Sign in card asks. */
export const SIGN_IN_TROUBLE_NOTE = "Your sign-in didn't go through."

/**
 * What a person reads in place of a CLI's raw error line: the offline line for a network
 * failure, a plain sign-in line for anything about tokens or auth headers (such a line can
 * quote header text, so it is never shown), else null (the text is fine as it is).
 */
export function friendlyFailure(text: string | null | undefined): string | null {
  const t = (text ?? '').trim()
  if (!t) return null
  if (isNetworkFailure(t)) return NO_INTERNET_NOTE
  if (
    /authorization header|auth token|oauth[_ ]token|replacement character|U\+FFFD|invalid (?:api key|bearer)|failed to authenticate|\bunauthori[sz]ed\b|\b401\b/i.test(
      t
    )
  )
    return SIGN_IN_TROUBLE_NOTE
  return null
}

/**
 * The one line a chat shows while the API cannot be reached (2026-12-22: supercut's Conductor and
 * #588 filled with ~30 identical "API Error: Can't reach the API server … (ENOTFOUND)" bubbles,
 * one per automatic retry). `tries` counts the failed tries so far.
 */
export const OFFLINE_PREFIX = 'Offline: waiting for the network'
export function offlineLine(tries: number): string {
  return tries > 1
    ? `${OFFLINE_PREFIX}… (${tries} tries). I'll carry on by myself once it's back.`
    : `${OFFLINE_PREFIX}… I'll carry on by myself once it's back.`
}

/** The line once the network is back: the same bubble, rewritten (never a second one). */
export function backOnlineLine(tries: number, ms: number): string {
  const min = Math.round(ms / 60_000)
  const took = min >= 1 ? ` for ${min} min` : ''
  return `Was offline${took} (${tries} ${tries === 1 ? 'try' : 'tries'}). Back online, carrying on.`
}

/** A bubble that only says the API was unreachable: the CLI's error line or one of our offline notes. */
export function isOfflineBubble(text: string | null | undefined): boolean {
  const t = (text ?? '').trim()
  if (!t) return false
  if (t.startsWith(OFFLINE_PREFIX)) return true
  if (t.startsWith(NO_INTERNET_NOTE) && t.length < 400) return true
  return isNetworkFailure(t)
}

/**
 * Fold the offline bubbles of a transcript into one line (older chats kept one per retry, and an
 * append-only log keeps both our waiting line and the back-online line):
 * - a run followed by the back-online line goes: that line already says what happened;
 * - a run of 2+, or any offline line with more after it, becomes one line with the count;
 * - a lone line still at the end (it may still be waiting) stays as it is.
 * Generic over the item shape so the renderer and the phone share it.
 */
export function foldOfflineRuns<T>(
  items: T[],
  textOf: (item: T) => string | null,
  rewrite: (first: T, line: string) => T
): T[] {
  let out: T[] | null = null
  let i = 0
  while (i < items.length) {
    const t = textOf(items[i])
    if (t === null || !isOfflineBubble(t)) {
      out?.push(items[i])
      i++
      continue
    }
    let j = i + 1
    while (j < items.length) {
      const u = textOf(items[j])
      if (u === null || !isOfflineBubble(u)) break
      j++
    }
    const run = items.slice(i, j).map((it) => (textOf(it) ?? '').trim())
    const after = j < items.length ? (textOf(items[j]) ?? '').trim() : null
    if (after !== null && after.startsWith('Was offline') && after.includes('Back online')) {
      out ??= items.slice(0, i)
    } else if (run.length >= 2 || (j < items.length && !run[0].startsWith(OFFLINE_PREFIX))) {
      // (Our own waiting line alone stays: it is rewritten live and may still be waiting.)
      out ??= items.slice(0, i)
      const n = Math.max(1, run.filter((r) => isNetworkFailure(r)).length)
      // A run with more after it is over: say what happened, not that it still waits.
      const line =
        j < items.length
          ? `Was offline: ${n} ${n === 1 ? 'try' : 'tries'} could not reach the API server.`
          : offlineLine(n)
      out.push(rewrite(items[i], line))
    } else {
      out?.push(items[i])
    }
    i = j
  }
  return out ?? items
}
