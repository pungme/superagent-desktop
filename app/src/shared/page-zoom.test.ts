import { describe, expect, it } from 'vitest'
import { firstZoom } from './page-zoom'

describe('the zoom a page starts with', () => {
  it("keeps the person's own, a whole step, also as Chromium hands it back", () => {
    for (const z of [1, 1.2, 0.9, 0.3, 3, 1.2000000000000002, 1.1999999]) expect(firstZoom(z)).toBeCloseTo(z, 5)
  })
  it('drops what a screen frame left, and nonsense', () => {
    for (const z of [0.4476, 0.256, 0.776, 0.2, 0.34, 0, 5, NaN]) expect(firstZoom(z)).toBe(1)
  })
})
