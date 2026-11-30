import { useLayoutEffect, type RefObject } from 'react'

/** The bend's radius, the same as the agents list's branches (conductor-wires.css --r). */
export const WIRE_R = 8

/**
 * The opened agent's wire as ONE path: down from under the Conductor's dot, one quarter curve of
 * radius `r`, and straight into the header card's edge at its tile's height. It replaced a line and
 * a bordered "elbow" box that met and overlapped at the bend (translucent, so the joint was darker,
 * and the border-radius corner was jagged).
 */
export function wirePath(p: { x: number; y0: number; y1: number; x1: number; r?: number }): string {
  const r = Math.max(0, Math.min(p.r ?? WIRE_R, p.y1 - p.y0, p.x1 - p.x))
  const n = (v: number): string => String(Math.round(v * 1000) / 1000)
  return `M${n(p.x)} ${n(p.y0)}V${n(p.y1 - r)}A${n(r)} ${n(r)} 0 0 0 ${n(p.x + r)} ${n(p.y1)}H${n(p.x1)}`
}

/** The stroke width and the x of its centre so both edges land on device pixels. */
export function crispLine(x: number, dpr: number): { w: number; x: number } {
  const w = dpr >= 2 ? 1.5 : 1
  const dev = Math.round(w * dpr) // 3 device px at 2x, 1 at 1x
  const left = Math.round((x - w / 2) * dpr) // the left edge on a whole device pixel
  return { w: dev / dpr, x: (left + dev / 2) / dpr }
}

/** A y (or the end of a horizontal run) on whole device pixels, for a horizontal stroke centre. */
export function crispY(y: number, w: number, dpr: number): number {
  const dev = Math.round(w * dpr)
  return (Math.round((y - w / 2) * dpr) + dev / 2) / dpr
}

/**
 * Draws the wire in `svg` (absolutely placed over `.oa-top`) from the root dot to the header card.
 * Measured after layout and whenever the header row or the card changes size; never on scroll.
 */
export function useOaWire(svg: RefObject<SVGSVGElement | null>, key: unknown): void {
  useLayoutEffect(() => {
    const el = svg.current
    const top = el?.parentElement
    if (!el || !top) return
    const draw = (): void => {
      const root = top.querySelector<HTMLElement>('.oa-root')
      const card = top.querySelector<HTMLElement>('.oa-card')
      const tile = card?.querySelector<HTMLElement>('.oa-tile')
      const path = el.querySelector('path')
      if (!root || !card || !tile || !path) return
      const dpr = window.devicePixelRatio || 1
      const s = el.getBoundingClientRect()
      const rr = root.getBoundingClientRect()
      const c = card.getBoundingClientRect()
      const t = tile.getBoundingClientRect()
      if (rr.width === 0 || c.width === 0) return
      // Work in the svg's own space but snap against the screen's device pixels.
      const { w, x: ax } = crispLine(rr.left + rr.width / 2, dpr)
      const ay = crispY(t.top + t.height / 2, w, dpr)
      const d = wirePath({
        x: ax - s.left,
        y0: rr.bottom - s.top + 2, // just under the dot's ring
        y1: ay - s.top,
        x1: c.left - s.left + 1 // into the card's border
      })
      if (path.getAttribute('d') !== d) path.setAttribute('d', d)
      const sw = String(w)
      if (path.getAttribute('stroke-width') !== sw) path.setAttribute('stroke-width', sw)
    }
    draw()
    const ro = new ResizeObserver(draw)
    ro.observe(top)
    const card = top.querySelector('.oa-card')
    if (card) ro.observe(card)
    // A move without a resize (the window dragged to a screen of another scale).
    const mq = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`)
    mq.addEventListener('change', draw)
    return () => {
      ro.disconnect()
      mq.removeEventListener('change', draw)
    }
  }, [svg, key])
}
