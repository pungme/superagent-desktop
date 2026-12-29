import { useCallback, useRef } from 'react'

/**
 * The agents list's bottom fade (conductor-wires.css `--fade-b`): FADE px while more is below,
 * shrinking to 0 over the last FADE px of scroll so the last card is whole at the end, and none on
 * a list that does not scroll.
 *
 * It was a CSS scroll-driven animation (`animation-timeline: scroll(self)`, 2026-12-17). Blink
 * services every scroll timeline of the page on every frame and the ones of lists that came and
 * went (each Conductor mounted, let go, mounted again) piled up: after an afternoon the window's
 * main thread did nothing but walk them (2026-12-21, a symbolicated sample of the window at 95 %:
 * `UpdateScrollSnapshotClients`, `UpdateAnimationTiming`). A scroll listener costs nothing while
 * nobody scrolls.
 */
export const FADE = 28

export function bottomFade(scrollHeight: number, clientHeight: number, scrollTop: number): number {
  if (scrollHeight <= clientHeight + 1) return 0
  const left = scrollHeight - clientHeight - scrollTop
  // Scrolled to the end reads a fraction short on a fractional layout (0.5px in the compact column).
  if (left < 1) return 0
  return Math.round(Math.min(FADE, Math.max(0, left)) * 10) / 10
}

/** The top edge's fade (`--fade-t`): none at the start, growing over the first FADE px of scroll. */
export function topFade(scrollHeight: number, clientHeight: number, scrollTop: number): number {
  if (scrollHeight <= clientHeight + 1 || scrollTop < 1) return 0
  return Math.round(Math.min(FADE, scrollTop) * 10) / 10
}

/**
 * A card's branch and dot fade out as they scroll up toward the pinned source, so they never run
 * into its ring or get cut in half by the mask above it (2026-11-30). The line is where a dot is
 * gone: the source's band (--sticky-y + --node-y) plus LEAD below the list's top. Whole while the
 * dot's top is LEAD below the line, gone once its bottom has crossed it: what the old
 * `view(block <line> 0px)` / `exit -18px exit 100%` timeline did, per card.
 */
export const LEAD = 18

export function wireOpacity(dotTop: number, dotBottom: number, line: number): number {
  const start = line + LEAD
  const end = line - Math.max(0, dotBottom - dotTop)
  if (dotTop >= start) return 1
  if (dotTop <= end) return 0
  return Math.round(((dotTop - end) / (start - end)) * 100) / 100
}

const num = (cs: CSSStyleDeclaration, name: string): number =>
  parseFloat(cs.getPropertyValue(name)) || 0

/** Each card's `--wire-o` (and `data-wire-fade` while it is below 1), from where its dot is. */
function fadeWires(el: HTMLElement): void {
  const cards = el.querySelectorAll<HTMLElement>('.cd-tree.cards > .cr')
  if (!cards.length) return
  const cs = getComputedStyle(el)
  const line =
    el.getBoundingClientRect().top +
    el.clientTop +
    num(cs, '--sticky-y') +
    num(cs, '--node-y') +
    LEAD
  // Every position first, then the writes: a write between two reads lays the page out again.
  const faded: [HTMLElement, number][] = []
  for (const card of cards) {
    const r = card.querySelector<HTMLElement>('.cr-dot')?.getBoundingClientRect()
    if (r) faded.push([card, r.height ? wireOpacity(r.top, r.bottom, line) : 1])
  }
  for (const [card, o] of faded) {
    const was = card.dataset.wireFade
    if (o >= 1) {
      if (was === undefined) continue
      delete card.dataset.wireFade
      card.style.removeProperty('--wire-o')
    } else if (was !== String(o)) {
      card.dataset.wireFade = String(o)
      card.style.setProperty('--wire-o', String(o))
    }
  }
}

/** Keep `--fade-b` and `--fade-t` on the element current, and its cards' wire fade: on scroll, on a resize of it or
 *  of what it holds. */
export function watchBottomFade(el: HTMLElement): () => void {
  let shown = -1
  let shownTop = 0
  let queued = 0
  const update = (): void => {
    queued = 0
    fadeWires(el)
    // All three read before either write, or the second read lays the page out again.
    const { scrollHeight, clientHeight, scrollTop } = el
    const v = bottomFade(scrollHeight, clientHeight, scrollTop)
    const t = topFade(scrollHeight, clientHeight, scrollTop)
    if (v !== shown) {
      shown = v
      el.style.setProperty('--fade-b', `${v}px`)
    }
    if (t !== shownTop) {
      shownTop = t
      el.style.setProperty('--fade-t', `${t}px`)
    }
  }
  const soon = (): void => {
    if (!queued) queued = requestAnimationFrame(update)
  }
  // On scroll at once: the fade moves with the content in the same frame.
  el.addEventListener('scroll', update, { passive: true })
  // The list's own size (the window, a pane opening beside it) and anything that changes what it
  // holds (a card added, a line wrapping, a picture strip arriving): at most one read a frame.
  const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(soon)
  // Its direct children too, for growth by CSS alone (a card's height transition).
  const watched = new Set<Element>()
  const observeChildren = (): void => {
    if (!sizes) return
    for (const c of el.children)
      if (!watched.has(c)) {
        watched.add(c)
        sizes.observe(c)
      }
    for (const c of watched)
      if (c.parentElement !== el) {
        watched.delete(c)
        sizes.unobserve(c)
      }
  }
  sizes?.observe(el)
  observeChildren()
  const kids =
    typeof MutationObserver === 'undefined'
      ? null
      : new MutationObserver((records) => {
          if (records.some((r) => r.target === el && r.type === 'childList')) observeChildren()
          soon()
        })
  kids?.observe(el, { childList: true, subtree: true, characterData: true, attributes: true })
  const loaded = (): void => soon()
  el.addEventListener('load', loaded, true)
  update()
  return () => {
    el.removeEventListener('scroll', update)
    el.removeEventListener('load', loaded, true)
    sizes?.disconnect()
    kids?.disconnect()
    if (queued) cancelAnimationFrame(queued)
  }
}

/** A ref callback for the list: watches the element while it is mounted (the list comes and goes). */
export function useBottomFade(): (el: HTMLElement | null) => void {
  const stop = useRef<(() => void) | null>(null)
  return useCallback((el: HTMLElement | null) => {
    stop.current?.()
    stop.current = el ? watchBottomFade(el) : null
  }, [])
}
