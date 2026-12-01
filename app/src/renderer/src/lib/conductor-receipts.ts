/**
 * Whether a Conductor routing call (spawn, send, rename, close, merge, reopen, connect) really
 * happened, read from its RESULT, never from the call. A refused or failed call must not read
 * "Started" / "Sent": a guard that turned a brief away created nothing.
 *
 * Success means the result came back without an error and named the agent it acted on
 * ("[agent:<chat id>]", `agentMark` in shared/conductor.ts). Receipts are judged when the
 * transcript is rendered, so transcripts saved before this existed read right too.
 */
import { routingTool, outcomeOfResult } from '../../../shared/routing-outcome'

export type ReceiptOutcome = 'pending' | 'ok' | 'failed'
/** What a receipt row shows: the receipt, a quiet "Not started: why" line, or nothing. */
export type ReceiptVerdict = 'show' | 'failed' | 'hide'

export interface ReceiptCall {
  id: string
  name: string
  ref?: { chatId?: string; ticket?: number; title?: string }
  /** Set when the call is made ('pending') and again when its result arrives. */
  outcome?: ReceiptOutcome
  /** Why it failed: the tool's own words. */
  why?: string
}

export { routingTool, outcomeOfResult }

/** A call's outcome, with the rule for transcripts saved before outcomes were kept. */
export function outcomeOf(c: ReceiptCall): ReceiptOutcome {
  if (c.outcome) return c.outcome
  // Saved by main for a turn no window showed, before it kept outcomes (main/legacy-routing.ts):
  // no ref and no outcome says nothing about the call. Unknown is not "Not closed": draw nothing.
  if (!c.ref) return 'pending'
  // Older transcripts: the result's agent id was copied into ref.chatId only on success
  // (a refused spawn has none). A send whose input named a chat id cannot be told apart.
  return c.ref?.chatId ? 'ok' : 'failed'
}

const norm = (s?: string): string => (s ?? '').trim().toLowerCase()

/** Whether a later successful call did what this failed one tried. */
function sameTarget(tool: string, a: ReceiptCall, b: ReceiptCall): boolean {
  if (tool === 'conductor_spawn_session')
    return !!norm(a.ref?.title) && norm(a.ref?.title) === norm(b.ref?.title)
  if (a.ref?.ticket != null && a.ref.ticket === b.ref?.ticket) return true
  return !!a.ref?.chatId && a.ref.chatId === b.ref?.chatId
}

/**
 * What each routing call in a transcript shows, by tool id (other tools are not in the map).
 * - ok → the receipt;
 * - pending → nothing yet (the receipt appears once the result says it happened);
 * - failed → a quiet "Not started: why" line, hidden when the same thing then succeeded: a later
 *   success of the same tool on the same target, or the very next routing call, if it is the same
 *   tool and succeeded or is still running (a retry with a reworded brief and title).
 */
export function receiptVerdicts(calls: ReceiptCall[]): Map<string, ReceiptVerdict> {
  const routing = calls.flatMap((c) => {
    const tool = routingTool(c.name)
    return tool ? [{ c, tool, outcome: outcomeOf(c) }] : []
  })
  const out = new Map<string, ReceiptVerdict>()
  routing.forEach(({ c, tool, outcome }, i) => {
    if (outcome === 'ok') return void out.set(c.id, 'show')
    if (outcome === 'pending') return void out.set(c.id, 'hide')
    const later = routing.slice(i + 1).filter((r) => r.outcome === 'ok' && r.tool === tool)
    const next = routing[i + 1]
    const retried =
      later.some((r) => sameTarget(tool, c, r.c)) ||
      (!!next && next.tool === tool && next.outcome !== 'failed')
    out.set(c.id, retried ? 'hide' : 'failed')
  })
  return out
}
