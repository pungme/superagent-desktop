import { useEffect, useRef, type RefObject } from 'react'

/**
 * The Conductor's moving lights cost frames: each working card runs a light down its wire and a
 * pulsing dot, 60 frames a second, in the renderer and the GPU helper. Only cards the person can see
 * move, and at most MAX_MOVING of them: a card scrolled out of the list, or past the cap, gets
 * `data-still` and its loops stop (main.css).
 *
 * Done on the DOM, for the list's whole life: one IntersectionObserver, and a MutationObserver that
 * hands it cards as they appear. A list update re-renders nothing here and never flips a card that
 * stays on screen (flipping restarts its animation).
 */
export const MAX_MOVING = 8

export function useMotionBudget(tree: RefObject<HTMLElement | null>): void {
  const live = useRef<{ root: HTMLElement; stop: () => void } | null>(null)
  // After every render, a cheap check: the list element is the one being watched (a filter or the
  // narrow list may put a new one in its place).
  useEffect(() => {
    const root = tree.current
    if (live.current?.root === root) return
    live.current?.stop()
    live.current = root ? { root, stop: watch(root) } : null
  })
  useEffect(
    () => () => {
      live.current?.stop()
      live.current = null
    },
    []
  )
}

function watch(root: HTMLElement): () => void {
  if (typeof IntersectionObserver === 'undefined') return () => undefined
  const seen = new Set<Element>()
  const watched = new WeakSet<Element>()
  const apply = (): void => {
    let moving = 0
    for (const el of root.querySelectorAll<HTMLElement>('.cr')) {
      const move = seen.has(el) && moving < MAX_MOVING
      if (move && el.classList.contains('working')) moving++
      // Only a change is written: a card that stays on screen keeps its animation running.
      if (el.hasAttribute('data-still') === move) el.toggleAttribute('data-still', !move)
    }
  }
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (e.isIntersecting) seen.add(e.target)
        else seen.delete(e.target)
      }
      apply()
    },
    { root: null, rootMargin: '40px' }
  )
  const take = (): void => {
    for (const el of root.querySelectorAll('.cr')) {
      if (watched.has(el)) continue
      watched.add(el)
      io.observe(el)
    }
    for (const el of [...seen]) if (!el.isConnected) seen.delete(el)
    apply()
  }
  const mo = new MutationObserver(take)
  mo.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] })
  take()
  return () => {
    mo.disconnect()
    io.disconnect()
  }
}
