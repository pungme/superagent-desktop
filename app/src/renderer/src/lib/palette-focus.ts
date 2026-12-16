/**
 * Make sure the command palette's search field really has the keyboard.
 *
 * ⌘K is a native menu accelerator, so it fires wherever the OS keyboard focus is:
 * in a browser pane or the terminal (separate native views) or another window of
 * the app. DOM `focus()` only moves the caret inside the shell page; if a native
 * view still owns the OS focus, the field shows a caret-less box and typing goes
 * nowhere. And a single `focus()` is one try: a chat switch, the composer's own
 * refocus, or a menu closing a beat later takes it away again.
 *
 * So: ask the shell to take the OS focus first, then claim the field now and keep
 * claiming it for a short while whenever focus has fallen out of the palette
 * (onto nothing, or onto the page behind). Focus that is already somewhere inside
 * the palette (a row, the scope chip, the field itself) is left alone.
 */
export interface PaletteFocusEnv {
  field: () => HTMLElement | null
  active: () => Element | null
  /** Is this element part of the palette (so it is not a thief)? */
  inside: (el: Element | null) => boolean
  /** Give the OS keyboard focus to the shell's own page (not a native view). */
  focusShell: () => void
  /** Run `fn` after `ms` (0 = next frame); returns a cancel. */
  later: (fn: () => void, ms: number) => () => void
}

/** When, after opening, the field is claimed again if something took focus. */
export const CLAIM_AT_MS = [0, 50, 120, 250, 500, 900]

export function holdPaletteFocus(env: PaletteFocusEnv): () => void {
  const claim = (): void => {
    const field = env.field()
    if (!field) return
    const active = env.active()
    if (active === field) return
    if (active && env.inside(active)) return
    field.focus()
  }
  env.focusShell()
  claim()
  const cancels = CLAIM_AT_MS.map((ms) => env.later(claim, ms))
  return () => cancels.forEach((c) => c())
}
