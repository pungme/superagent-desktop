import type { Virtualizer } from '@tanstack/react-virtual'
import { settledAbove } from './picture-memory'

/**
 * A transcript row changed height: does the view move with it, so that what is being read stays put?
 *
 * The library's own answer leaves out rows it measured before while the view scrolls up, to spare browsers
 * whose scrolling a correction interrupts. Chromium's goes on, and without the correction everything on
 * screen leaps by the difference in one frame (2026-12-30: 472 px, a reply whose pictures came back).
 *
 * - Measured for the first time: its guess was wrong by the difference, so any row that starts above.
 * - Measured before: a row that is wholly above. One across the top edge, such as a reply being written,
 *   grows below what is being read (the library's rule too), unless what grew is a picture of it that is
 *   itself above the edge (`above`).
 */
export function movesWithRow(
  item: { start: number },
  /** The height it had, when it was measured before. */
  known: number | undefined,
  offset: number,
  above: () => boolean = () => false
): boolean {
  if (item.start >= offset) return false
  return known === undefined || item.start + known <= offset || above()
}

/**
 * `redraw` draws the list again at once. The library does so itself when it corrects the scroll; a row that
 * changes height in the view it leaves to the next frame, so one frame showed a hole below it, or two rows
 * over each other. Called after the size observer and before the paint, once however many rows changed.
 */
export function followRowResizes<S extends Element, I extends Element>(
  v: Virtualizer<S, I>,
  redraw: () => void = () => undefined
): void {
  v.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, inst) => {
    const known = inst.itemSizeCache.get(item.key)
    const offset = (inst.scrollOffset ?? 0) + inst.scrollAdjustments
    if (movesWithRow(item, known, offset, () => settledAbove(inst.elementsCache.get(item.key)))) return true
    // The last row has nothing below it to move: a reply being written costs nothing more.
    if (known !== undefined && item.index < inst.options.count - 1 && !waiting.has(inst)) {
      waiting.add(inst)
      queueMicrotask(() => {
        waiting.delete(inst)
        redraw()
      })
    }
    return false
  }
}

const waiting = new WeakSet<object>()
