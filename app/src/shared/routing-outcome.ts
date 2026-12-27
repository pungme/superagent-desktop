/**
 * Whether a Conductor routing call (spawn, send, rename, update, close, merge, reopen, connect) happened,
 * read from its RESULT. Shared by the window (lib/conductor-receipts.ts) and main, which writes the
 * receipts of turns no window showed (main/legacy-routing.ts).
 */
import { agentIdOf } from './conductor'

const ROUTING =
  /^mcp__[a-z0-9-]+__(conductor_(?:spawn|send_to|merge|close|adopt|rename|update|reopen)_session)$/i

/** The routing tool a call is ("conductor_spawn_session"), or null for any other tool. */
export function routingTool(name: string): string | null {
  const m = ROUTING.exec(name)
  return m ? m[1] : null
}

// Results that name the agent but still say it did not happen (a backend that drops is_error).
const FAILED_WORDS = /^(?:Not sent:|Session [^\n]*? but the brief was not sent)/

/**
 * What Claude writes as the result of a call that was cut (Stop, or a message that took over). It says the
 * person refused, and nobody did. With "stopped while running" the call had begun, and Superagent finishes
 * what it began; without it the call never ran. A real No reads "The user declined this action in Superagent.",
 * and one with a reason goes on "the user said:": neither is this.
 */
const CUT = /^The user doesn['’]t want to proceed with this tool use\. The tool use was rejected\b/
export const NEVER_RAN = 'It was stopped before it ran.'
export const CUT_WHILE_RUNNING = 'It was stopped while it ran.'
/** Claude's other words for a call that ended early: they do not say whether a cut or a No ended it, nor how far it got. */
const UNCLEAR = /^(?:The user doesn['’]t want to take this action right now\.|\[Request interrupted by user(?: for tool use)?\])/
export const STOPPED_EARLY = 'It was stopped before it finished.'
const SKIPPED = /^\[Tool call skipped: the turn ended .*before this call ran\b/

/** Why a call did not happen, in words for the person. Chats saved before 2026-12-25 hold Claude's own text. */
export function plainWhy(why: string | undefined): string | undefined {
  if (!why || /the user said:/i.test(why)) return why
  if (SKIPPED.test(why)) return NEVER_RAN
  if (UNCLEAR.test(why)) return STOPPED_EARLY
  if (!CUT.test(why)) return why
  return /stopped while running/i.test(why) ? CUT_WHILE_RUNNING : NEVER_RAN
}

/** A routing call's outcome from its result's text and error flag. */
export function outcomeOfResult(
  text: string,
  isError: boolean
): { outcome: 'ok' | 'failed'; why?: string } {
  const named = agentIdOf(text)
  const clean = text.replace(/\s*\[agent:[^\]\s]+\]/g, '').trim()
  if (isError || !named || FAILED_WORDS.test(clean))
    return { outcome: 'failed', why: plainWhy(clean || undefined) }
  return { outcome: 'ok' }
}

/**
 * A spawn Superagent turned into a send to the agent that already had the work
 * (shared/route-match.ts, conductor-tools `routeFirst`): its receipt reads "Sent to", not "Started".
 */
export function isRedirectResult(text: string): boolean {
  return /\binstead of starting a new agent\b/.test(text)
}
