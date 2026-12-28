import { net, session, type Session } from 'electron'

let replacement: Session | undefined
let generation = 0

/** Public favicon / image fetches can share the same dead Chromium session as
 * the updater after a network-service crash. Retry on a fresh in-memory session;
 * leave browser/login sessions and their cookies alone.
 */
export async function recoveringFetch(url: string, options?: RequestInit): Promise<Response> {
  const used = replacement
  try {
    return await (used ? used.fetch(url, options) : net.fetch(url, options))
  } catch (error) {
    if (!String((error as Error)?.message ?? error).includes('net::ERR_FAILED')) throw error
    if (replacement === used)
      replacement = session.fromPartition(`superagent-public-fetch-${++generation}`, {
        cache: false
      })
    return replacement!.fetch(url, options)
  }
}
