import type { Turn } from './device-frame'

/**
 * A snip of the simulator's screen, frozen while the person selects.
 *
 * The frozen picture comes in two ways up. A streamed frame is the framebuffer, which stays upright
 * when the device turns, so it is drawn turned. simctl's still is already drawn the way the device is
 * held. Turning that one too squashed it and put the selection on another part of the screen.
 */

/** How a picture of `w` × `h` has to be turned to look the way the device is held. */
export function pictureTurn(held: Turn, w: number, h: number): Turn {
  return w > h ? 'portrait' : held
}

export type Transform = [number, number, number, number, number, number]

/**
 * The selected part as a canvas: its size, and the transform to draw the whole picture with, so that
 * only that part lands on it. `sel` is in shares of the screen as seen; `w` × `h` the picture's pixels.
 */
export function cropOf(
  sel: { x: number; y: number; w: number; h: number },
  w: number,
  h: number,
  turn: Turn
): { width: number; height: number; transform: Transform } {
  const [W, H] = turn === 'portrait' ? [w, h] : [h, w]
  // Whole pixels: a part of one would blur the text in the crop.
  const x = Math.round(sel.x * W)
  const y = Math.round(sel.y * H)
  return {
    width: Math.max(1, Math.round(sel.w * W)),
    height: Math.max(1, Math.round(sel.h * H)),
    transform:
      turn === 'left'
        ? [0, 1, -1, 0, W - x, -y]
        : turn === 'right'
          ? [0, -1, 1, 0, -x, H - y]
          : [1, 0, 0, 1, -x, -y]
  }
}
