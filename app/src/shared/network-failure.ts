/**
 * A turn that failed because the Mac could not reach the network (2026-12-11, #243's mail send:
 * "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)" three times
 * over two hours). That is an outage, not a stall: nothing the agent did was wrong, so resuming
 * it must not use up the stall caps, and it must be tried again once the network is back.
 */
const NETWORK_FAILURE =
  /can'?t reach the api server|\b(?:ENOTFOUND|EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ESOCKETTIMEDOUT)\b|getaddrinfo|fetch failed|check your internet/i

/** A short reply that is the CLI's network error line (a long report that mentions a timeout is not). */
export function isNetworkFailure(text: string | null | undefined): boolean {
  const t = (text ?? '').trim()
  if (!t || t.length > 400) return false
  return NETWORK_FAILURE.test(t)
}

/** Seconds between tries while the network is down: 2, 4, 8, then every 10 minutes. */
export function networkRetryMs(tries: number): number {
  return Math.min(10 * 60_000, 120_000 * 2 ** Math.max(0, tries))
}
/** How long after the outage began an agent is still brought back by itself. */
export const NETWORK_WINDOW_MS = 12 * 3_600_000
