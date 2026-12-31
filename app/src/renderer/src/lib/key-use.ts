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
 * A press of the mouse or trackpad on the button. Return and Space on a focused button, and a press by a
 * script, count no clicks (`detail` 0); a script's is not trusted either. So a key is not allowed by
 * someone typing on. Without a mouse: VoiceOver's own click, Mouse Keys, or the paired phone (`CLICK_HELP`).
 */
export function isPointerClick(e: { isTrusted: boolean; detail: number }): boolean {
  return e.isTrusted && e.detail > 0
}

/** What the card says after a press that was no click. */
export const CLICK_HELP =
  'Only a click allows a key, so no key press does it by accident. With VoiceOver: on the button, VO-Command-F5 brings the pointer and VO-Shift-Space clicks. Without a mouse: Mouse Keys in System Settings → Accessibility, or your paired phone.'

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
