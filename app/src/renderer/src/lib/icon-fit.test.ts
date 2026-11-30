import { describe, expect, it } from 'vitest'
import { fitFromAlpha } from './icon-fit'

const N = 48

/** An n×n alpha map from a predicate on the pixel's centre in 0..1 coordinates. */
function map(solid: (x: number, y: number) => boolean): Uint8Array {
  const a = new Uint8Array(N * N)
  for (let y = 0; y < N; y++)
    for (let x = 0; x < N; x++) a[y * N + x] = solid((x + 0.5) / N, (y + 0.5) / N) ? 255 : 0
  return a
}

/** A rounded square from `lo` to `hi` with corner radius `r` (all in 0..1). */
const rounded =
  (lo: number, hi: number, r: number) =>
  (x: number, y: number): boolean => {
    if (x < lo || x > hi || y < lo || y > hi) return false
    const cx = Math.min(Math.max(x, lo + r), hi - r)
    const cy = Math.min(Math.max(y, lo + r), hi - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r
  }

describe('fitFromAlpha', () => {
  it('an opaque square picture (iOS icon, favicon on a solid square) fills the tile', () => {
    expect(
      fitFromAlpha(
        map(() => true),
        N
      ).kind
    ).toBe('bleed')
  })

  it("an SVG with its own rounded corners (wepush-portal's) fills the tile", () => {
    expect(fitFromAlpha(map(rounded(0, 1, 0.22)), N).kind).toBe('bleed')
  })

  it("a macOS app icon (supercut's: a squircle in Apple's ~10% margin) is cropped to the squircle", () => {
    const fit = fitFromAlpha(map(rounded(0.1, 0.9, 0.18)), N)
    expect(fit.kind).toBe('padded')
    if (fit.kind !== 'padded') return
    expect(fit.box.l).toBeCloseTo(0.1, 1)
    expect(fit.box.t).toBeCloseTo(0.1, 1)
    expect(fit.box.w).toBeCloseTo(0.8, 1)
    expect(fit.box.h).toBeCloseTo(0.8, 1)
  })

  it('a logo on transparency (a mascot, a wordmark) sits inset', () => {
    // A disc and a bar: not a filled square.
    const mascot = (x: number, y: number): boolean =>
      (x - 0.4) ** 2 + (y - 0.45) ** 2 < 0.09 || (y > 0.75 && y < 0.85 && x > 0.2 && x < 0.9)
    expect(fitFromAlpha(map(mascot), N).kind).toBe('glyph')
    // A shape drawn to its own box (levantto's squirrel touches all four edges).
    const squirrel = (x: number, y: number): boolean =>
      (x - 0.5) ** 2 / 0.25 + (y - 0.5) ** 2 / 0.25 <= 1 && !(x > 0.5 && y < 0.5)
    expect(fitFromAlpha(map(squirrel), N).kind).toBe('glyph')
    // A wide wordmark across the middle.
    expect(
      fitFromAlpha(
        map((_x, y) => y > 0.4 && y < 0.6),
        N
      ).kind
    ).toBe('glyph')
  })

  it('a wide picture whose content is square in real pixels still counts as square', () => {
    // 2:1 picture, content box 0.4 of the width and 0.8 of the height = 0.8h × 0.8h.
    const fit = fitFromAlpha(
      map((x, y) => x > 0.3 && x < 0.7 && y > 0.1 && y < 0.9),
      N,
      2
    )
    expect(fit.kind).toBe('padded')
  })

  it('an empty picture is a glyph (the neutral fill shows)', () => {
    expect(
      fitFromAlpha(
        map(() => false),
        N
      ).kind
    ).toBe('glyph')
  })
})
