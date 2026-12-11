/**
 * Safety net for the native browser view, which paints above ALL of the app's
 * HTML: a view that stays attached at stale or oversized bounds covers the
 * sidebar and the chat (the "browser overlays everything" report).
 *
 * Pure, no Electron, so the rules are testable.
 */
export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

/** A visible pane's renderer must speak up at least this often (it sends every ~1 s). */
export const PANE_ALIVE_MS = 4000

/**
 * Keep a pane's bounds inside the window's content area. Anything NaN, negative
 * in size or entirely outside collapses to zero size; anything that spills past
 * an edge is cut at the edge.
 */
export function clampToContent(b: Rect, content: { width: number; height: number }): Rect {
  const ok = [b.x, b.y, b.width, b.height].every((n) => Number.isFinite(n))
  if (!ok || b.width <= 0 || b.height <= 0 || content.width <= 0 || content.height <= 0) {
    return { x: 0, y: 0, width: 0, height: 0 }
  }
  const x0 = Math.max(0, b.x)
  const y0 = Math.max(0, b.y)
  const x1 = Math.min(content.width, b.x + b.width)
  const y1 = Math.min(content.height, b.y + b.height)
  if (x1 <= x0 || y1 <= y0) return { x: 0, y: 0, width: 0, height: 0 }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 }
}

/** True when a visible pane has not been heard from by its renderer for too long. */
export function paneIsStale(lastHeardAt: number | undefined, now: number): boolean {
  return lastHeardAt !== undefined && now - lastHeardAt > PANE_ALIVE_MS
}

/**
 * Where a pane that nobody is looking at is parked so it keeps compositing.
 *
 * Not at 0,0: a window's page is NOT a child view, so a child view attached
 * "at index 0" still paints ABOVE the app (probed on Electron: children are 0
 * before and 1 after, the app is never among them). A parked pane at 0,0 laid
 * a half-window page over the sidebar and chat for as long as it stayed
 * parked: the "browser overlays everything" report. At the window's bottom
 * right corner only one pixel of it is inside the window, yet it keeps its
 * full size, so the page lays out and photographs at the size the phone wants.
 */
export function parkedBounds(size: { width: number; height: number }, content: { width: number; height: number }): Rect {
  return { x: Math.max(0, content.width - 1), y: Math.max(0, content.height - 1), width: size.width, height: size.height }
}
