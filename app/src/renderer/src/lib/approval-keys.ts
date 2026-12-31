import { cmdKey, ctrlKey } from './platform'
import { saysStop } from '../../../shared/quick-reply'
/**
 * The keys of the Conductor's approval strip (the agents' permission requests above Main's
 * message box, ConductorEscalations.tsx). One place for what each key does, what the buttons show
 * and what the cheat sheet lists.
 *
 * Rules (2026-12-01, "also include the keyboard shortcut"):
 * - Only ⌘ chords, and Esc only while the strip itself has focus: a bare key never answers a
 *   request while someone types.
 * - The keys work while the strip shows, the message box focused or not. ⌘⏎ ALWAYS approves while
 *   a request is open (unless the field says only "stop": that allows nothing), text typed or not (2026-12-15, "when i press cmd enter to accept while theres
 *   a text, it send text instead of accept the command"): the typed text stays in the box, unsent.
 *   The other chords give way to a field with text: ⌘⌫ deletes to the line start, ⌘I and ⌘⇧↑/↓
 *   keep the field's meaning. With no request pending nothing here listens, so ⌘⏎ is Send then.
 * - Chosen against the cheat sheet of #216 (shared/shortcut-sheet.ts there): ⌥↑/⌥↓ already move
 *   through the agents while typing, ⌥⌘↑/↓ switch projects, ⌘⇧I goes to the newest question; ⌘I,
 *   ⌘⌫ and ⌘⇧↑/↓ were free.
 */

export type ApprovalAction = 'approve' | 'deny' | 'inspect' | 'prev' | 'next'

export interface ApprovalKey {
  action: ApprovalAction
  /** As a person reads it, one entry per alternative. */
  keys: string[][]
  label: string
  when?: string
}

export const APPROVAL_KEYS: readonly ApprovalKey[] = [
  { action: 'approve', keys: [['⌘', '↩']], label: 'Approve the request' },
  {
    action: 'deny',
    keys: [['⌘', '⌫'], ['Esc']],
    label: 'Deny the request',
    when: 'Esc while the request has focus'
  },
  { action: 'inspect', keys: [['⌘', 'I']], label: 'Open the agent that asks' },
  {
    action: 'prev',
    keys: [
      ['⌘', '⇧', '↑'],
      ['⌘', '⇧', '↓']
    ],
    label: 'Previous / next request',
    when: 'when several agents wait'
  }
]

/** The hint a button carries, e.g. "⌘↩". */
export function hintOf(action: ApprovalAction): string {
  if (action === 'next') return '⌘⇧↓'
  if (action === 'prev') return '⌘⇧↑'
  const k = APPROVAL_KEYS.find((x) => x.action === action)
  return k ? k.keys[0].join('') : ''
}

/** A tooltip that names the key(s): "Approve (⌘↩)". */
export function tipOf(label: string, action: ApprovalAction): string {
  if (action === 'deny') return `${label} (⌘⌫, or Esc on the request)`
  return `${label} (${hintOf(action)})`
}

interface KeyLike {
  key: string
  metaKey: boolean
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
}

/**
 * What a key does to the strip, or null. `typing` = the focused field has text in it (its own
 * keys win, except ⌘⏎, which always approves); `onStrip` = focus is inside the strip (Esc denies there); `several` = more than one
 * request waits (paging).
 */
export function approvalKeyAction(
  e: KeyLike,
  { typing, onStrip, several, saysStop = false }: { typing: boolean; onStrip: boolean; several: boolean; saysStop?: boolean }
): ApprovalAction | null {
  if (e.key === 'Escape' && !cmdKey(e) && !ctrlKey(e) && !e.altKey && !e.shiftKey)
    return onStrip ? 'deny' : null
  if (!cmdKey(e) || ctrlKey(e) || e.altKey) return null
  // "stop" is never a yes: the message box has it.
  if (saysStop && e.key === 'Enter') return null
  // ⌘⏎ answers the open request even over typed text: the person means Approve, not Send.
  if (!e.shiftKey && e.key === 'Enter') return 'approve'
  if (typing) return null
  if (!e.shiftKey) {
    if (e.key === 'Backspace') return 'deny'
    if (e.key.toLowerCase() === 'i') return 'inspect'
    return null
  }
  if (!several) return null
  if (e.key === 'ArrowUp') return 'prev'
  if (e.key === 'ArrowDown') return 'next'
  return null
}

/** The focused field holds nothing but "stop", in the words a Conductor's stop knows. */
export function fieldSaysStop(el: Element | null): boolean {
  if (!fieldHasText(el)) return false
  const text = el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement ? el.value : (el?.textContent ?? '')
  return saysStop(text)
}

/** The focused element is a text field with something typed in it. */
export function fieldHasText(el: Element | null): boolean {
  if (!el) return false
  if (el instanceof HTMLTextAreaElement) return el.value.length > 0
  if (el instanceof HTMLInputElement) {
    const t = el.type
    return (
      (t === 'text' || t === 'search' || t === '' || t === 'url' || t === 'email') &&
      el.value.length > 0
    )
  }
  if ((el as HTMLElement).isContentEditable)
    return ((el as HTMLElement).textContent ?? '').length > 0
  return false
}
