import { describe, expect, it } from 'vitest'
import { accentFromRGBA } from './icon-accent'

/** n pixels of one colour, as RGBA bytes. */
function fill(n: number, rgba: [number, number, number, number]): number[] {
  return Array.from({ length: n }, () => rgba).flat()
}

describe('accentFromRGBA', () => {
  it('reads the hue of a coloured icon', () => {
    const a = accentFromRGBA(fill(100, [52, 120, 246, 255]))
    expect(a).not.toBeNull()
    expect(Math.abs(a!.h - 219)).toBeLessThanOrEqual(3)
  })

  it('has no accent for a black, white or grey icon', () => {
    expect(accentFromRGBA(fill(100, [0, 0, 0, 255]))).toBeNull()
    expect(accentFromRGBA(fill(100, [255, 255, 255, 255]))).toBeNull()
    expect(accentFromRGBA(fill(100, [128, 128, 130, 255]))).toBeNull()
    expect(accentFromRGBA(fill(100, [0, 0, 0, 0]))).toBeNull()
  })

  it('ignores a speck of colour on a monochrome logo', () => {
    const px = [...fill(97, [20, 20, 20, 255]), ...fill(3, [255, 40, 40, 255])]
    expect(accentFromRGBA(px)).toBeNull()
  })

  it('takes the colour the icon is mostly made of, not its white glyph', () => {
    const px = [...fill(60, [255, 120, 20, 255]), ...fill(40, [255, 255, 255, 255])]
    const a = accentFromRGBA(px)!
    expect(Math.abs(a.h - 26)).toBeLessThanOrEqual(4)
  })

  it('keeps the saturation calm', () => {
    const a = accentFromRGBA(fill(100, [0, 255, 0, 255]))!
    expect(a.s).toBeLessThanOrEqual(72)
    const b = accentFromRGBA(fill(100, [150, 110, 100, 255]))
    if (b) expect(b.s).toBeGreaterThanOrEqual(42)
  })
})
