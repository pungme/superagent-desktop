import { cmdKey, ctrlKey } from './platform'
/**
 * The in-window dictation key, ⌥Space. On a Mac ⌥Space types a no-break space
 * (U+00A0), so every event of the gesture has to be swallowed: the first press,
 * the key repeats while it is held (those were let through, and each one moved
 * the text over by a space), and the release. A space that got in anyway is
 * taken back out.
 */

export const NBSP = String.fromCharCode(0xa0)

/** ⌥Space and nothing else held with it (⌃⌥Space and ⌘⌥Space belong to others). */
export function isDictationKey(
  e: Pick<KeyboardEvent, 'altKey' | 'code' | 'ctrlKey' | 'metaKey'>
): boolean {
  return e.altKey && e.code === 'Space' && !ctrlKey(e) && !cmdKey(e)
}

/**
 * The text as it was if the key put a space at the caret: `before` and `caret`
 * are the field just before the key, `after` is it now. Null when nothing of the
 * key's got in (the usual case, the press was swallowed) or when the text
 * changed in some other way, which is left alone.
 */
export function withoutStraySpace(before: string, caret: number, after: string): string | null {
  if (after === before) return null
  for (const space of [NBSP, ' ']) {
    if (after === before.slice(0, caret) + space + before.slice(caret)) return before
  }
  return null
}
