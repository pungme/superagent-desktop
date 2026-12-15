import { cmdKey, ctrlKey } from '../lib/platform'
/**
 * Drag to reorder the sidebar's Conductor cards (`ConductorSection`), and the slide when the order
 * changes some other way (⌃⌥⌘↑/↓, another window). Pointer events, so mouse and trackpad behave
 * the same; a press that moves less than `DRAG_AFTER` px stays a click. While dragging, the card
 * follows the pointer lifted, the others slide out of its way, a dashed slot shows where it lands,
 * and the list scrolls when the pointer nears its top or bottom edge. Esc puts it back.
 * Styles: `conductor-reorder.css`. The order rules: `shared/conductor-order.ts`.
 */
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { flushSync } from 'react-dom'
import { dropSlot, moveTo } from '../../../shared/conductor-order'

/** Px the pointer must travel before a press becomes a drag (a click under it opens the Conductor). */
export const DRAG_AFTER = 4
/** Px from the scroller's edge where the list starts scrolling, and its top speed per frame. */
const EDGE = 40
const MAX_SPEED = 14
/** The slide of every card that moves, and of the drop. */
const SLIDE_MS = 180
const ROW = '[data-testid="sidebar-conductor-row"]'

interface Drag {
  id: string
  pointerId: number
  x0: number
  y0: number
  y: number
  on: boolean
  ids: string[]
  from: number
  els: HTMLElement[]
  tops: number[]
  heights: number[]
  gap: number
  scroller: HTMLElement | null
  scroll0: number
  slot: number
  ghost: HTMLElement | null
  raf: number
  /** Takes this drag's window listeners off. */
  off: () => void
}

function scrollerOf(el: HTMLElement): HTMLElement | null {
  for (let p = el.parentElement; p; p = p.parentElement) {
    const o = getComputedStyle(p).overflowY
    if ((o === 'auto' || o === 'scroll') && p.scrollHeight > p.clientHeight) return p
  }
  return null
}

const reduced = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * `ids`: the cards in the order shown. `commit(order)` must re-render them in that order
 * synchronously (it runs inside flushSync) and save it. Returns the list's ref, the pointer-down
 * handler for it, and `slideTo(order)` for an order changed elsewhere.
 */
export function useConductorReorder(
  ids: string[],
  commit: (order: string[]) => void
): {
  listRef: React.RefObject<HTMLDivElement | null>
  onPointerDown: (e: React.PointerEvent) => void
  slideTo: (order: string[]) => void
  /** The order set here in the last 2 s: an overview that left before it was saved is put in it. */
  justSet: () => string[] | null
} {
  const listRef = useRef<HTMLDivElement | null>(null)
  const idsRef = useRef(ids)
  const commitRef = useRef(commit)
  const last = useRef<{ order: string[]; at: number } | null>(null)
  const apply = (order: string[]): void => {
    last.current = { order, at: Date.now() }
    commitRef.current(order)
  }
  const justSet = useCallback((): string[] | null => {
    const l = last.current
    return l && Date.now() - l.at < 2000 ? l.order : null
  }, [])
  useLayoutEffect(() => {
    idsRef.current = ids
    commitRef.current = commit
  })
  const drag = useRef<Drag | null>(null)
  /** Where each card was before an order change, for the slide (FLIP). */
  const before = useRef<Map<string, number> | null>(null)

  const rowsNow = (): HTMLElement[] =>
    listRef.current ? [...listRef.current.querySelectorAll<HTMLElement>(ROW)] : []

  /** Records where every card is now; the next render with a new order slides them from there. */
  const snapshot = useCallback((): void => {
    const m = new Map<string, number>()
    for (const el of rowsNow()) {
      const id = el.dataset.ws
      if (id) m.set(id, el.getBoundingClientRect().top)
    }
    before.current = m
  }, [])

  const key = ids.join('\n')
  useLayoutEffect(() => {
    const m = before.current
    before.current = null
    if (!m || reduced()) return
    for (const el of rowsNow()) {
      const was = el.dataset.ws ? m.get(el.dataset.ws) : undefined
      if (was == null) continue
      const d = was - el.getBoundingClientRect().top
      if (Math.abs(d) < 0.5) continue
      el.style.transition = 'none'
      el.style.transform = `translateY(${d}px)`
      void el.offsetHeight
      el.style.transition = `transform ${SLIDE_MS}ms cubic-bezier(0.2, 0.8, 0.2, 1)`
      el.style.transform = ''
      window.setTimeout(() => {
        el.style.transition = ''
      }, SLIDE_MS + 40)
    }
  }, [key])

  const slideTo = useCallback(
    (order: string[]): void => {
      if (order.join('\n') === idsRef.current.join('\n')) return
      snapshot()
      apply(order)
    },
    [snapshot]
  )

  /** Lays the cards out for the pointer's place: the dragged one under it, the rest out of its way. */
  const layout = (d: Drag): void => {
    const scrolled = d.scroller ? d.scroller.scrollTop - d.scroll0 : 0
    const dy = d.y - d.y0 + scrolled
    const mid = d.tops[d.from] + d.heights[d.from] / 2 + dy
    const others = d.els.map((_, i) => i).filter((i) => i !== d.from)
    const slot = dropSlot(
      others.map((i) => d.tops[i] + d.heights[i] / 2),
      mid
    )
    d.slot = slot
    const step = d.heights[d.from] + d.gap
    others.forEach((i, j) => {
      const shift = i > d.from && j < slot ? -step : i < d.from && j >= slot ? step : 0
      d.els[i].style.transform = shift ? `translateY(${shift}px)` : ''
    })
    d.els[d.from].style.transform = `translateY(${dy}px) scale(1.02)`
    // The slot it lands in: where the card would sit at `slot` among the others.
    const land = landTop(d)
    if (d.ghost) d.ghost.style.transform = `translateY(${land}px)`
  }

  const landTop = (d: Drag): number => {
    const others = d.els.map((_, i) => i).filter((i) => i !== d.from)
    if (d.slot === 0) return d.tops[0]
    const prev = others[d.slot - 1]
    const shift = prev > d.from ? -(d.heights[d.from] + d.gap) : 0
    return d.tops[prev] + shift + d.heights[prev] + d.gap
  }

  const autoScroll = (d: Drag): void => {
    d.raf = 0
    if (!d.on || !d.scroller) return
    const r = d.scroller.getBoundingClientRect()
    const v =
      d.y < r.top + EDGE
        ? -Math.ceil(((r.top + EDGE - d.y) / EDGE) * MAX_SPEED)
        : d.y > r.bottom - EDGE
          ? Math.ceil(((d.y - (r.bottom - EDGE)) / EDGE) * MAX_SPEED)
          : 0
    if (!v) return
    const was = d.scroller.scrollTop
    d.scroller.scrollTop = was + Math.max(-MAX_SPEED, Math.min(MAX_SPEED, v))
    if (d.scroller.scrollTop !== was) layout(d)
    d.raf = requestAnimationFrame(() => autoScroll(d))
  }

  const begin = (d: Drag): void => {
    const list = listRef.current
    if (!list) return
    const els = rowsNow()
    const from = els.findIndex((el) => el.dataset.ws === d.id)
    if (from < 0) return
    const base = list.getBoundingClientRect().top
    d.els = els
    d.from = from
    d.ids = els.map((el) => el.dataset.ws ?? '')
    d.tops = els.map((el) => el.getBoundingClientRect().top - base)
    d.heights = els.map((el) => el.getBoundingClientRect().height)
    d.gap = els.length > 1 ? Math.max(0, d.tops[1] - d.tops[0] - d.heights[0]) : 6
    d.scroller = scrollerOf(list)
    d.scroll0 = d.scroller?.scrollTop ?? 0
    d.slot = from
    const ghost = document.createElement('div')
    ghost.className = 'sc-drop-slot'
    ghost.dataset.testid = 'sidebar-conductor-drop'
    const box = els[from].getBoundingClientRect()
    const lbox = list.getBoundingClientRect()
    ghost.style.height = `${d.heights[from]}px`
    ghost.style.left = `${box.left - lbox.left}px`
    ghost.style.width = `${box.width}px`
    ghost.style.transform = `translateY(${d.tops[from]}px)`
    list.appendChild(ghost)
    d.ghost = ghost
    d.on = true
    list.classList.add('sc-dragging')
    els[from].classList.add('sc-lifted')
    try {
      list.setPointerCapture(d.pointerId)
    } catch {
      /* the pointer is gone already */
    }
    getSelection()?.removeAllRanges()
  }

  const end = (d: Drag, drop: boolean): void => {
    d.off()
    drag.current = null
    if (!d.on) return
    if (d.raf) cancelAnimationFrame(d.raf)
    d.on = false
    // The click that follows this pointer-up must not open the card (or an agent on it).
    const swallow = (e: MouseEvent): void => {
      e.stopPropagation()
      e.preventDefault()
      window.removeEventListener('click', swallow, true)
    }
    window.addEventListener('click', swallow, true)
    window.setTimeout(() => window.removeEventListener('click', swallow, true), 400)
    const list = listRef.current
    const order = moveTo(d.ids, d.id, d.slot)
    const moved = drop && order.join('\n') !== d.ids.join('\n')
    const row = d.els[d.from]
    const target = moved ? landTop(d) - d.tops[d.from] : 0
    if (!moved) for (const el of d.els) if (el !== row) el.style.transform = ''
    row.classList.remove('sc-lifted')
    row.classList.add('sc-landing')
    row.style.transform = `translateY(${target}px)`
    const finish = (): void => {
      flushSync(() => {
        if (moved) apply(order)
      })
      for (const el of d.els) {
        el.style.transition = 'none'
        el.style.transform = ''
        el.classList.remove('sc-landing')
      }
      d.ghost?.remove()
      list?.classList.remove('sc-dragging')
      void list?.offsetHeight
      for (const el of d.els) el.style.transition = ''
    }
    window.setTimeout(finish, reduced() ? 0 : SLIDE_MS)
  }

  const onMove = (e: PointerEvent): void => {
    const d = drag.current
    if (!d || e.pointerId !== d.pointerId) return
    d.y = e.clientY
    if (!d.on) {
      if (Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < DRAG_AFTER) return
      begin(d)
      if (!d.on) return
    }
    // Carried out of the sidebar, a card is on its way into a split window (Sidebar's pointer
    // follower): the reorder lets go and puts it back.
    const aside = listRef.current?.closest('aside')
    if (aside && e.clientX > aside.getBoundingClientRect().right) {
      end(d, false)
      return
    }
    e.preventDefault()
    layout(d)
    if (!d.raf) d.raf = requestAnimationFrame(() => autoScroll(d))
  }
  const onUp = (e: PointerEvent): void => {
    const d = drag.current
    if (d && e.pointerId === d.pointerId) end(d, true)
  }
  const onCancel = (e: PointerEvent): void => {
    const d = drag.current
    if (d && e.pointerId === d.pointerId) end(d, false)
  }
  const onKey = (e: KeyboardEvent): void => {
    const d = drag.current
    if (d?.on && e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      end(d, false)
    }
  }

  const onPointerDown = (e: React.PointerEvent): void => {
    if (e.button !== 0 || ctrlKey(e) || cmdKey(e) || drag.current) return
    const row = (e.target as HTMLElement).closest<HTMLElement>(ROW)
    const id = row?.dataset.ws
    if (!row || !id || idsRef.current.length < 2) return
    drag.current = {
      id,
      pointerId: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      y: e.clientY,
      on: false,
      ids: [],
      from: -1,
      els: [],
      tops: [],
      heights: [],
      gap: 6,
      scroller: null,
      scroll0: 0,
      slot: -1,
      ghost: null,
      raf: 0,
      off: () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onCancel)
        window.removeEventListener('keydown', onKey, true)
      }
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    window.addEventListener('keydown', onKey, true)
  }

  // A drag in progress when the section goes away (collapsed, project removed) ends quietly.
  useEffect(
    () => () => {
      const d = drag.current
      if (d) end(d, false)
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  )

  return { listRef, onPointerDown, slideTo, justSet }
}
