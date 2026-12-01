/**
 * Which card shows its hover toolbar, decided calmly (2026-12-01: "i hover and it like going all
 * haywire"). The toolbar used to follow `:hover` exactly: it blinked on every card the pointer
 * crossed, vanished in the 8px gap between cards and before the pointer reached it.
 *
 * - Nothing shown yet: a card's toolbar appears after the pointer rests on it `showMs` (~100 ms),
 *   so sweeping down the list shows nothing.
 * - Leaving a card keeps its toolbar `hideMs` (~250 ms): crossing the gap or overshooting the edge
 *   does not drop it.
 * - Once a toolbar is up, entering another card hands it over at once (no gap, no second delay),
 *   so moving between neighbours never shows zero or two toolbars.
 */
export type HoverIntent = {
  enter: (id: string) => void
  leave: (id: string) => void
  /** Drop everything now (the list went away, an agent opened). */
  clear: () => void
  current: () => string | null
}

export const SHOW_MS = 100
export const HIDE_MS = 250

export function createHoverIntent(
  onChange: (id: string | null) => void,
  { showMs = SHOW_MS, hideMs = HIDE_MS } = {},
  timers: {
    set: (f: () => void, ms: number) => unknown
    clear: (h: unknown) => void
  } = {
    set: (f, ms) => setTimeout(f, ms),
    clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
  }
): HoverIntent {
  let shown: string | null = null
  let pending: string | null = null
  let showT: unknown = null
  let hideT: unknown = null
  const set = (id: string | null): void => {
    if (shown === id) return
    shown = id
    onChange(id)
  }
  const stopShow = (): void => {
    if (showT != null) timers.clear(showT)
    showT = null
    pending = null
  }
  const stopHide = (): void => {
    if (hideT != null) timers.clear(hideT)
    hideT = null
  }
  return {
    enter(id) {
      stopHide()
      if (shown === id) return stopShow()
      if (shown != null) {
        stopShow()
        return set(id)
      }
      if (pending === id) return
      stopShow()
      pending = id
      showT = timers.set(() => {
        showT = null
        pending = null
        set(id)
      }, showMs)
    },
    leave(id) {
      if (pending === id) stopShow()
      if (shown !== id) return
      stopHide()
      hideT = timers.set(() => {
        hideT = null
        if (shown === id) set(null)
      }, hideMs)
    },
    clear() {
      stopShow()
      stopHide()
      set(null)
    },
    current: () => shown
  }
}
