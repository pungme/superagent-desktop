import type { GuardrailAsk } from '../../../preload'
import type { ApprovalAction } from './approval-keys'

/**
 * The card of an agent's request to use a key, when this window has it: the very object the agent's own
 * chat draws, found by the request's id, so every copy shows and answers the same thing. Not the box a
 * key is typed in, not a saved login: those stay where they are.
 */
export function keyUseOf(
  asks: readonly GuardrailAsk[],
  approval: { requestId: string; toolName?: string; preview: string } | undefined
): GuardrailAsk | undefined {
  if (!approval || !/__run_with_key$/.test(approval.toolName ?? '')) return undefined
  const a = asks.find((x) => x.requestId === approval.requestId)
  return a?.kind === 'login' && a.card ? a : undefined
}

/**
 * What the strip's keys do while it shows something about a key (`openOnly`): never an answer, since ⌘⏎
 * counts while someone types to the Conductor. With the card there ⌘⏎ says that a click is needed;
 * without it, it opens the agent.
 */
export function keyAtKeyCard(
  a: ApprovalAction,
  cardHere: boolean
): 'say-click' | 'inspect' | 'prev' | 'next' | null {
  if (a === 'approve') return cardHere ? 'say-click' : 'inspect'
  return a === 'deny' ? null : a
}
