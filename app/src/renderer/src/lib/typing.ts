/**
 * Is the keyboard in a field (a box, or an editor such as the file viewer's)? Window-wide single
 * keys (Return renames, Backspace deletes a file) must not fire while it is.
 */
export function isTypingIn(el: Element | null): boolean {
  if (!el) return false
  return (
    el.tagName === 'INPUT' ||
    el.tagName === 'TEXTAREA' ||
    (el as HTMLElement).isContentEditable === true
  )
}
