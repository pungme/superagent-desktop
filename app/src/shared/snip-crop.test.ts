import { describe, expect, it } from 'vitest'
import { cropOf, pictureTurn, type Transform } from './snip-crop'

const put = ([a, b, c, d, e, f]: Transform, x: number, y: number): number[] => [
  a * x + c * y + e,
  b * x + d * y + f
]

describe('which way a frozen picture is turned', () => {
  it('turns the framebuffer with the device, and leaves the still as it is', () => {
    expect(pictureTurn('left', 402, 874)).toBe('left')
    expect(pictureTurn('right', 402, 874)).toBe('right')
    expect(pictureTurn('left', 2622, 1206)).toBe('portrait')
    expect(pictureTurn('right', 2622, 1206)).toBe('portrait')
    expect(pictureTurn('portrait', 1206, 2622)).toBe('portrait')
    expect(pictureTurn('portrait', 1920, 1080)).toBe('portrait')
  })
})

describe('the crop is the part selected', () => {
  const sel = { x: 0.25, y: 0.5, w: 0.5, h: 0.25 }
  it('upright', () => {
    const c = cropOf(sel, 400, 800, 'portrait')
    expect([c.width, c.height]).toEqual([200, 200])
    expect(put(c.transform, 100, 400)).toEqual([0, 0])
  })
  // A 400 × 800 framebuffer is seen 800 × 400: the selection starts at 200, 200 and is 400 × 100.
  it('turned left: seen (x, y) is the framebuffer’s (y, 800 - x)', () => {
    const c = cropOf(sel, 400, 800, 'left')
    expect([c.width, c.height]).toEqual([400, 100])
    expect(put(c.transform, 200, 600)).toEqual([0, 0])
    expect(put(c.transform, 300, 200)).toEqual([400, 100])
  })
  it('turned right: seen (x, y) is the framebuffer’s (400 - y, x)', () => {
    const c = cropOf(sel, 400, 800, 'right')
    expect([c.width, c.height]).toEqual([400, 100])
    expect(put(c.transform, 200, 200)).toEqual([0, 0])
    expect(put(c.transform, 100, 600)).toEqual([400, 100])
  })
  it('never an empty canvas', () => {
    expect(cropOf({ x: 0, y: 0, w: 0.0001, h: 0.0001 }, 400, 800, 'left')).toMatchObject({
      width: 1,
      height: 1
    })
  })
})
