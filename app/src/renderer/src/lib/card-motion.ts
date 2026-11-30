import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react'

/**
 * The Conductor's agent cards move instead of jumping (FLIP), all on the compositor:
 *
 * - appear: a card that was not in the list fades and slides in (a filter tab revealing it, an agent
 *   leaving Closed). A brand-new agent keeps its own spawn animation (`.cr.fresh`).
 * - order: when the list re-sorts, every card glides from where it was to where it is. Its wire and
 *   dot are part of the card (`::before`, `.cr-dot`), and the spine runs the whole tree, so the
 *   connectors never tear; the tree keeps its old height until the glide ends so the spine does not
 *   end above a card still on its way.
 * - leave: the removed card's own (now detached) element is put back, absolutely, where it was, and
 *   fades and shrinks away while the others close the gap.
 * - in place: a pill whose words or state change cross-fades.
 *
 * Cheap by construction: layout is read only after a commit that changed the list's inputs
 * (`deps`) or when the tree resizes on its own; the positions before a change are that record,
 * plus what a glide in flight still has to go. Every write is a Web Animation of transform and
 * opacity, and nothing renders React per frame. Nothing moves on the first load, after `reset`
 * changes (another project), while the window is hidden, or for more than MAX_GHOSTS leavers.
 * Reduce motion: fades only.
 */
export const APPEAR_MS = 200
export const MOVE_MS = 260
export const LEAVE_MS = 200
export const MAX_GHOSTS = 6
/** When cards leave AND others arrive (a filter swapping the list), the leavers fade in this long
 *  and the newcomers wait for it: two lists never show on top of each other. */
export const SWAP_MS = 90
const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)'
const OWN = 'card-motion'

type Box = { top: number; left: number; width: number; height: number; el: HTMLElement }
type Snap = { boxes: Map<string, Box>; height: number }

/** The tree's moving parts: the cards, and anything else keyed with `data-motion` (group labels). */
const cardsOf = (root: HTMLElement): HTMLElement[] => [
  ...root.querySelectorAll<HTMLElement>(':scope > .cr[data-chat], :scope > [data-motion]')
]
const keyOf = (el: HTMLElement): string => el.dataset.chat ?? `m:${el.dataset.motion}`

/** Where each card sits in the tree's layout (transforms ignored: a glide in flight is not counted). */
function measure(root: HTMLElement): Snap {
  const boxes = new Map<string, Box>()
  for (const el of cardsOf(root)) {
    boxes.set(keyOf(el), {
      top: el.offsetTop,
      left: el.offsetLeft,
      width: el.offsetWidth,
      height: el.offsetHeight,
      el
    })
  }
  return { boxes, height: root.offsetHeight }
}

/** How far a card's glide still has to go, so a new one starts from where the card is seen. */
const glideLeft = new WeakMap<Animation, number>()
function offsetNow(el: Element): number {
  for (const a of ours(el)) {
    const dy = glideLeft.get(a)
    if (dy === undefined || a.playState !== 'running') continue
    const p = a.effect?.getComputedTiming().progress
    return typeof p === 'number' ? dy * (1 - p) : 0
  }
  return 0
}

const reduced = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

const ours = (el: Element): Animation[] => el.getAnimations().filter((a) => a.id === OWN)

export interface CardMotionOptions {
  /** What the list is made of; a change of any of them is when cards may move. */
  deps: readonly unknown[]
  /** Another project: the next list is a first load again. */
  reset: unknown
  /** A brand-new agent, which plays its own spawn animation instead of the appear. */
  isSpawn?: (chatId: string) => boolean
}

export function useCardMotion(tree: RefObject<HTMLElement | null>, opts: CardMotionOptions): void {
  const last = useRef<readonly unknown[] | null>(null)
  const primed = useRef<{ key: unknown; skip: boolean } | null>(null)
  // The layout after the last commit that changed the list, kept current while the tree resizes
  // on its own (a picture loading, a chip appearing).
  const rec = useRef<{ root: HTMLElement; snap: Snap } | null>(null)
  const { deps, reset, isSpawn } = opts

  useLayoutEffect(() => {
    const prev = last.current
    const changed =
      prev === null || prev.length !== deps.length || deps.some((d, i) => !Object.is(d, prev[i]))
    last.current = deps
    if (!changed) return
    const root = tree.current
    const before = rec.current
    const now = root ? measure(root) : null
    rec.current = root && now ? { root, snap: now } : null
    // An empty list (no tree): whatever shows next appears.
    if (!root || !now) return
    const p = primed.current
    if (!p || p.key !== reset) {
      // First list, or another project: shown as it is, and the reload after a switch too.
      primed.current = { key: reset, skip: p !== null }
      return
    }
    if (p.skip) {
      p.skip = false
      return
    }
    if (document.hidden || root.getClientRects().length === 0) return
    const from = before?.root === root ? before.snap : { boxes: new Map<string, Box>(), height: 0 }
    play(root, from, now, isSpawn)
  })

  // A tree that changes size by itself moved its cards: note where they are now. And in place: a
  // pill that changes its words or state cross-fades. Both re-attached only when the tree element
  // is replaced (an empty list becoming a list).
  const watching = useRef<{ root: HTMLElement; stop: () => void } | null>(null)
  useEffect(() => {
    const root = tree.current
    if (watching.current?.root === root) return
    watching.current?.stop()
    if (!root) {
      watching.current = null
      return
    }
    const ro =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            if (rec.current?.root === root) rec.current = { root, snap: measure(root) }
          })
    ro?.observe(root)
    const stopPills = crossFadePills(root)
    watching.current = {
      root,
      stop: () => {
        ro?.disconnect()
        stopPills()
      }
    }
  })
  useEffect(
    () => () => {
      watching.current?.stop()
      watching.current = null
    },
    []
  )
}

function crossFadePills(root: HTMLElement): () => void {
  if (typeof MutationObserver === 'undefined') return () => undefined
  const mo = new MutationObserver((records) => {
    if (document.hidden) return
    const pills = new Set<HTMLElement>()
    // Added and not removed: new. React moves a re-sorted card with a removal and an addition.
    const arrived = new Set<Node>()
    const left = new Set<Node>()
    for (const r of records) {
      for (const n of r.addedNodes) arrived.add(n)
      for (const n of r.removedNodes) left.add(n)
      const node = r.target.nodeType === 1 ? (r.target as Element) : r.target.parentElement
      const pill = node?.closest<HTMLElement>('.cr-pill')
      if (pill) pills.add(pill)
    }
    for (const pill of pills) {
      const card = pill.closest('.cr')
      // A card that just arrived fades in as a whole; a hovered one has its pill hidden.
      if (!card || (arrived.has(card) && !left.has(card)) || card.matches(':hover, :focus-within'))
        continue
      for (const a of ours(pill)) a.cancel()
      const a = pill.animate([{ opacity: 0.2 }, { opacity: 1 }], {
        duration: 180,
        easing: 'ease-out'
      })
      a.id = OWN
    }
  })
  mo.observe(root, {
    subtree: true,
    characterData: true,
    childList: true,
    attributes: true,
    attributeFilter: ['class']
  })
  return () => mo.disconnect()
}

function play(root: HTMLElement, before: Snap, now: Snap, isSpawn?: (id: string) => boolean): void {
  const fade = reduced()
  const cards = cardsOf(root)
  const view = root.getBoundingClientRect()
  const arriving = cards.some(
    (el) => !before.boxes.has(keyOf(el)) && !el.classList.contains('fresh')
  )
  const leaving = [...before.boxes.keys()].some((id) => !now.boxes.has(id))
  const swap = arriving && leaving

  for (const el of cards) {
    const id = keyOf(el)
    const was = before.boxes.get(id)
    const is = now.boxes.get(id)!
    if (!was) {
      if (
        el.classList.contains('fresh') ||
        (!!el.dataset.chat && isSpawn?.(id) && el.dataset.status !== 'closed')
      )
        continue
      const a = el.animate(
        fade
          ? [{ opacity: 0 }, { opacity: 1 }]
          : [
              { opacity: 0, transform: 'translateY(8px) scale(0.985)' },
              { opacity: 1, transform: 'none' }
            ],
        swap
          ? { duration: APPEAR_MS, delay: SWAP_MS, easing: 'ease-out', fill: 'backwards' }
          : { duration: APPEAR_MS, easing: 'ease-out' }
      )
      a.id = OWN
      continue
    }
    // From where it is seen (a glide in flight included) to its new place.
    const dy = was.top + offsetNow(el) - is.top
    for (const old of ours(el)) old.cancel()
    if (Math.abs(dy) < 1) continue
    const a = fade
      ? el.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' })
      : el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], {
          duration: MOVE_MS,
          easing: EASE,
          composite: 'add'
        })
    a.id = OWN
    if (fade) continue
    glideLeft.set(a, dy)
    // A card that jumps past others travels over them, not under (it is often first in the DOM).
    // A neighbour making room moves about one card; one that passes several is lifted, the
    // furthest highest.
    if (Math.abs(dy) > is.height * 1.5) {
      el.style.zIndex = String(2 + Math.min(50, Math.round(Math.abs(dy) / Math.max(1, is.height))))
      const down = (): void => {
        if (!ours(el).some((x) => x.playState === 'running')) el.style.zIndex = ''
      }
      a.onfinish = down
      a.oncancel = down
    }
  }

  // Leavers: their detached elements, back where they were for one fade.
  let ghosts = 0
  for (const [id, box] of before.boxes) {
    if (now.boxes.has(id) || ghosts >= MAX_GHOSTS) continue
    const top = view.top + box.top + root.clientTop
    if (top > innerHeight || top + box.height < 0 || box.el.isConnected) continue
    ghosts++
    const g = box.el
    for (const n of [g, ...g.querySelectorAll('[data-testid],[data-chat],[data-motion]')]) {
      n.removeAttribute('data-testid')
      n.removeAttribute('data-chat')
      n.removeAttribute('data-motion')
    }
    g.setAttribute('aria-hidden', 'true')
    g.setAttribute('data-still', '')
    g.classList.add('cm-ghost')
    Object.assign(g.style, {
      position: 'absolute',
      top: `${box.top}px`,
      left: `${box.left}px`,
      width: `${box.width}px`,
      height: `${box.height}px`,
      margin: '0'
    })
    // Before the live cards, so the ones gliding into its place are drawn over it.
    root.insertBefore(g, cards[0] ?? null)
    const a = g.animate(
      fade
        ? [{ opacity: 1 }, { opacity: 0 }]
        : [
            { opacity: 1, transform: 'none' },
            { opacity: 0, transform: 'scale(0.96)' }
          ],
      { duration: swap ? SWAP_MS : LEAVE_MS, easing: 'ease-in', fill: 'forwards' }
    )
    a.id = OWN
    const drop = (): void => g.remove()
    a.onfinish = drop
    a.oncancel = drop
  }

  // A shorter list keeps its height (and the spine its length) until the glides end.
  if (!fade && now.height < before.height - 1) {
    root.style.minHeight = `${before.height}px`
    window.setTimeout(() => {
      root.style.minHeight = ''
    }, MOVE_MS + 20)
  }
}
