import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

/**
 * Keeps the agents list's wires (conductor-wires.css) on whole device pixels. The list sits at a
 * fractional x (the chat column is a ratio of the window) and each card's first row at a
 * fractional y (text line heights), so a 1.5px wire on a Retina screen fell between pixels and
 * looked soft and lumpy. Two corrections, each under one device pixel:
 *  - `--snap-x` on the tree moves the whole tree (spine, branches, cards) so the spine's left edge
 *    lands on a device pixel;
 *  - `--snap-y` on each card moves its branch's bend and its dot so the wire's top edge does.
 * It also measures where the spine ends (--spine-end: the last card's dot) and how far the light on
 * it runs (--tree-h). Both are set on the spine, not on the tree: every card would inherit them, and
 * each change would restyle the whole list (--snap-x is registered as not inherited for the same reason).
 * Measured on layout and when the tree or anything above it changes size, never on scroll:
 * scrolling moves whole device pixels, so the fraction does not change.
 */
export function snapWires(tree: HTMLElement): void {
  const dpr = window.devicePixelRatio || 1
  const cs = getComputedStyle(tree)
  const v = (n: string): number => parseFloat(cs.getPropertyValue(n)) || 0
  const off = (x: number): number => (Math.round(x * dpr) - x * dpr) / dpr
  const ww = v('--ww')
  // Positions are taken inside the list's scroll box: Chromium draws a scrolling box as a layer of
  // its own whose origin it puts on a whole device pixel, so that is the grid the wires land on
  // (measured against the window instead, the full list at x = 816.19 came out smeared).
  const box = (tree.closest('.cd-list') ?? tree.parentElement ?? tree).getBoundingClientRect()
  const oldX = v('--snap-x')
  const rawLeft = tree.getBoundingClientRect().left - box.left - oldX
  const x = off(rawLeft + v('--gut') - v('--lane'))
  const cards = [...tree.querySelectorAll<HTMLElement>(':scope > .cr')]
  // Where a card rests: a glide in flight (lib/card-motion.ts, a Web Animation of transform that
  // fires no event when it ends) is taken out, so the snap holds once the card lands.
  const glide = (card: HTMLElement): number => {
    const t = getComputedStyle(card).transform
    return t && t !== 'none' ? new DOMMatrixReadOnly(t).m42 : 0
  }
  // All reads first, then the writes (a write between reads would lay the page out again each
  // time: 20 to 40 ms with a full list, two or three times per click). --snap-x moves everything
  // sideways only and --snap-y moves only the card's wire and dot, never its first row, so the
  // reads hold.
  const ys = cards.map((card) => {
    const icon = card.querySelector<HTMLElement>('.cr-top > .cr-icon')
    if (!icon) return null
    const b = icon.getBoundingClientRect()
    return off(b.top - glide(card) - box.top + b.height / 2 - ww / 2)
  })
  const snaps = cards.map((card, i) => {
    const y = ys[i]
    const cur = parseFloat(card.style.getPropertyValue('--snap-y')) || 0
    return { cur, y: y !== null && Math.abs(y - cur) > 0.001 ? y : null }
  })
  // Where the spine ends: the last card's dot, after its snap (its branch curves off above it).
  const last = cards[cards.length - 1]
  const lastDot = last?.querySelector<HTMLElement>('.cr-dot')
  let end = ''
  if (last && lastDot) {
    const d = lastDot.getBoundingClientRect()
    const { cur, y } = snaps[snaps.length - 1]
    const mid = d.top - glide(last) + d.height / 2 + (y === null ? 0 : y - cur)
    end = `${(tree.getBoundingClientRect().bottom - mid).toFixed(3)}px`
  }
  const height = `${tree.offsetHeight}px`
  const spine = tree.querySelector<HTMLElement>(':scope > .cd-spine')

  if (Math.abs(x - oldX) > 0.001) tree.style.setProperty('--snap-x', `${x.toFixed(3)}px`)
  cards.forEach((card, i) => {
    const y = snaps[i].y
    if (y !== null) card.style.setProperty('--snap-y', `${y.toFixed(3)}px`)
  })
  if (!spine) return
  if (end && spine.style.getPropertyValue('--spine-end') !== end)
    spine.style.setProperty('--spine-end', end)
  if (spine.style.getPropertyValue('--tree-h') !== height)
    spine.style.setProperty('--tree-h', height)
}

/** `live` false (a hidden view): nothing is measured; the first pass after it is shown does it. */
export function useWireSnap(ref: RefObject<HTMLElement | null>, live = true): void {
  const watch = useRef<{
    el: HTMLElement
    ro: ResizeObserver
    mo: MutationObserver | null
    frame: number
  } | null>(null)
  // Every render (cards come and go, text changes), plus size changes between renders: the list's
  // divider dragged, a window resized, a card growing. The tree mounts only once there are agents,
  // so the observer follows whichever tree is there.
  useLayoutEffect(() => {
    const tree = live ? ref.current : null
    if (watch.current && watch.current.el !== tree) {
      watch.current.ro.disconnect()
      watch.current.mo?.disconnect()
      watch.current = null
    }
    if (!tree) return
    snapWires(tree)
    if (!watch.current && typeof ResizeObserver !== 'undefined') {
      const later = (): void => {
        cancelAnimationFrame(w.frame)
        w.frame = requestAnimationFrame(() => snapWires(tree))
      }
      const w = {
        el: tree,
        frame: 0,
        ro: new ResizeObserver(later),
        // A line that a child component adds above the tree on its own (the Mac load line
        // appears after its first sample) moves the cards without resizing anything watched.
        mo: tree.parentElement ? new MutationObserver(later) : null
      }
      w.ro.observe(tree)
      if (tree.parentElement) w.mo?.observe(tree.parentElement, { childList: true })
      watch.current = w
    }
    // Whatever sits above the tree in the list (the header, the load line): when one of those
    // changes height the tree moves by a fraction without changing size. Taken again each pass:
    // the tree outlives the headers (the full list and the compact column draw different ones).
    const box = tree.parentElement
    if (box && watch.current) {
      watch.current.ro.observe(box)
      for (const el of box.children) if (el !== tree) watch.current.ro.observe(el)
    }
  })
  // An entrance animation or a sliding view moves the tree with a transform, which no resize
  // observer sees: measure again when one that contains the tree ends.
  useEffect(() => {
    let frame = 0
    const on = (e: Event): void => {
      const tree = ref.current
      if (!tree || !(e.target instanceof Node) || !e.target.contains(tree)) return
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => snapWires(tree))
    }
    window.addEventListener('animationend', on, true)
    window.addEventListener('transitionend', on, true)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('animationend', on, true)
      window.removeEventListener('transitionend', on, true)
    }
  }, [ref])
  useEffect(
    () => () => {
      if (watch.current) {
        cancelAnimationFrame(watch.current.frame)
        watch.current.ro.disconnect()
        watch.current.mo?.disconnect()
      }
    },
    []
  )
}
