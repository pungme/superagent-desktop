/**
 * Whether a Conductor routing call (spawn, send, rename, close, merge, reopen, connect) happened,
 * read from its RESULT. Shared by the window (lib/conductor-receipts.ts) and main, which writes the
 * receipts of turns no window showed (main/legacy-routing.ts).
 */
import { agentIdOf } from './conductor'

const ROUTING =
  /^mcp__[a-z0-9-]+__(conductor_(?:spawn|send_to|merge|close|adopt|rename|reopen)_session)$/i

/** The routing tool a call is ("conductor_spawn_session"), or null for any other tool. */
export function routingTool(name: string): string | null {
  const m = ROUTING.exec(name)
  return m ? m[1] : null
}

// Results that name the agent but still say it did not happen (a backend that drops is_error).
const FAILED_WORDS = /^(?:Not sent:|Session [^\n]*? but the brief was not sent)/

/** A routing call's outcome from its result's text and error flag. */
export function outcomeOfResult(
  text: string,
  isError: boolean
): { outcome: 'ok' | 'failed'; why?: string } {
  const named = agentIdOf(text)
  const clean = text.replace(/\s*\[agent:[^\]\s]+\]/g, '').trim()
  if (isError || !named || FAILED_WORDS.test(clean))
    return { outcome: 'failed', why: clean || undefined }
  return { outcome: 'ok' }
}

/**
 * A spawn Superagent turned into a send to the agent that already had the work
 * (shared/route-match.ts, conductor-tools `routeFirst`): its receipt reads "Sent to", not "Started".
 */
export function isRedirectResult(text: string): boolean {
  return /\binstead of starting a new agent\b/.test(text)
}
