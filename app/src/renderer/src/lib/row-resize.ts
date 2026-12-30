import type { Virtualizer } from '@tanstack/react-virtual'

/**
 * A transcript row changed height: does the view move with it, so that what is being read stays put?
 *
 * The library's own answer leaves out rows it measured before while the view scrolls up, to spare browsers
 * whose scrolling a correction interrupts. Chromium's goes on, and without the correction everything on
 * screen leaps by the difference in one frame (2026-12-30: 472 px, a reply whose pictures came back).
 *
 * - Measured for the first time: its guess was wrong by the difference, so any row that starts above.
 * - Measured before: only a row that is wholly above. One across the top edge, such as a reply that is being
 *   written, grows below what is being read (the library's rule too).
 */
export function movesWithRow(
  item: { start: number; size: number },
  /** The height it had, when it was measured before. */
  known: number | undefined,
  offset: number
): boolean {
  if (known === undefined) return item.start < offset
  return item.start + known <= offset
}

export function followRowResizes<S extends Element, I extends Element>(v: Virtualizer<S, I>): void {
  v.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, inst) =>
    movesWithRow(
      item,
      inst.itemSizeCache.get(item.key),
      (inst.scrollOffset ?? 0) + (inst as unknown as { scrollAdjustments: number }).scrollAdjustments
    )
}
