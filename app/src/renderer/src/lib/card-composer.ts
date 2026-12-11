import { ctrlKey } from './platform'
import type { ConductorSession } from '../../../shared/conductor'
/** A picture pasted or dropped into a card's composer. */
export type CardImage = { mediaType: string; data: string; url: string }

/** What a key does in a card's composer: Enter sends, Shift+Enter a new line, Esc lets go. */
export function composerKey(e: {
  key: string
  shiftKey: boolean
  altKey?: boolean
  metaKey?: boolean
  ctrlKey?: boolean
  isComposing?: boolean
  nativeEvent?: { isComposing?: boolean }
}): 'send' | 'blur' | null {
  // A Japanese / Chinese input method uses Enter to pick a word: never a send.
  if (e.isComposing || e.nativeEvent?.isComposing) return null
  if (e.key === 'Escape') return 'blur'
  if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !ctrlKey(e)) return 'send'
  return null
}

/**
 * The card's tail with what was just sent added at the end, until the agent's own tail (re-read
 * after a send) carries it. Lines in the format `conductor:peek` gives ("USER: …").
 */
export function tailWithSent(tail: string, sent: { text: string; pics: number }[]): string {
  const fresh = sent.filter((m) => !tail.includes(m.text.slice(0, 80)) || !m.text)
  if (!fresh.length) return tail
  const lines = fresh.map(
    (m) => `USER: ${m.text}${m.pics ? `${m.text ? ' ' : ''}[${m.pics} picture${m.pics > 1 ? 's' : ''}]` : ''}`
  )
  return [tail.replace(/\s+$/, ''), ...lines].filter(Boolean).join('\n')
}

/** The state a card had when its composer took the keys: where it stays until they are let go. */
export type HeldPlace = { chatId: string; state: ConductorSession['state']; status: ConductorSession['status'] }

/**
 * The sessions to ORDER the list by while a card's composer has the keys: that card keeps the
 * state it had then, so sending (Waiting → Working) never moves it out from under the person's
 * hands. Only the place is held: the card itself shows its real state, and it glides to its new
 * group when the composer is let go.
 */
export function holdPlace(sessions: ConductorSession[], held: HeldPlace | null): ConductorSession[] {
  if (!held) return sessions
  return sessions.map((s) =>
    s.chatId === held.chatId && (s.state !== held.state || s.status !== held.status)
      ? { ...s, state: held.state, status: held.status }
      : s
  )
}
