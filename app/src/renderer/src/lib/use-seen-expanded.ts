import { useEffect, useRef } from 'react'
import { EXPANDED_SEEN_MS } from '../../../shared/conductor-close'

/**
 * A card kept expanded for a few seconds, in a window the person is looking at, is a card they read:
 * main stores it as seen (`conductor:seen`), so a finished agent can then close (shared/conductor-
 * close.ts). Hovering does not count (a pointer crossing the list opens a card for a moment).
 */
export function useSeenWhileExpanded(expanded: Set<string>): void {
  const timers = useRef(new Map<string, number>())
  useEffect(() => {
    const t = timers.current
    const lookingAtIt = (): boolean => document.visibilityState === 'visible' && document.hasFocus()
    for (const id of expanded) {
      if (t.has(id)) continue
      t.set(
        id,
        window.setTimeout(() => {
          if (lookingAtIt()) window.cove.conductorSeen?.(id)
        }, EXPANDED_SEEN_MS)
      )
    }
    for (const [id, h] of [...t]) {
      if (expanded.has(id)) continue
      window.clearTimeout(h)
      t.delete(id)
    }
  }, [expanded])
  useEffect(
    () => () => {
      for (const h of timers.current.values()) window.clearTimeout(h)
      timers.current.clear()
    },
    []
  )
}
