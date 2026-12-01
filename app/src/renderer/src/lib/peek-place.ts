/**
 * Where a slim agent row's hover peek goes (2026-12-01: "did you remove the when hover show a bit
 * more details…"). The row itself never grows any more (#227: growing it pushed every card below),
 * so the detail floats in a card of its own beside the row.
 *
 * - Room on the left of the row (the agents column sits right of Main's chat): the peek sits to the
 *   left, `GAP` from the row, its top level with the row's top, kept inside the window. It never
 *   covers the row, so the pointer can always reach the row and its toolbar.
 * - No room (the column starts near the window's left edge): it lies over the list just under the
 *   row (above it when there is no room below) and lets the pointer through (`through`), so the
 *   rows under it can still be hovered and clicked.
 */
export type Rect = { left: number; top: number; right: number; bottom: number }
export type PeekPlace = {
  left: number
  top: number
  side: 'left' | 'below' | 'above'
  through: boolean
}

export const PEEK_W = 340
export const GAP = 10
export const EDGE = 8

export function placePeek(
  row: Rect,
  size: { width?: number; height: number },
  view: { width: number; height: number }
): PeekPlace {
  const w = size.width ?? PEEK_W
  const h = size.height
  const clampTop = (t: number): number => Math.max(EDGE, Math.min(t, view.height - h - EDGE))
  if (row.left - GAP - w >= EDGE) {
    return { left: row.left - GAP - w, top: clampTop(row.top), side: 'left', through: false }
  }
  const left = Math.max(EDGE, Math.min(row.left + 24, view.width - w - EDGE))
  if (row.bottom + 6 + h <= view.height - EDGE || row.top - 6 - h < EDGE) {
    return { left, top: clampTop(row.bottom + 6), side: 'below', through: true }
  }
  return { left, top: row.top - 6 - h, side: 'above', through: true }
}
