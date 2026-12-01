import { describe, expect, it } from 'vitest'
import { PAIR_MIN, fitStrip, stripPlan, tileWidth, tilesThatFit } from './thumb-strip'

describe('thumb strip', () => {
  it('fits whole tiles with gaps between them', () => {
    // 360px list: card text column ~306px, tiles 92 + 6.
    expect(tilesThatFit(306, 92, 6)).toBe(3)
    expect(tilesThatFit(580, 92, 6)).toBe(5)
    expect(tilesThatFit(288, 92, 6)).toBe(3)
    expect(tilesThatFit(287, 92, 6)).toBe(2)
    expect(tilesThatFit(0, 92, 6)).toBe(1)
    expect(tilesThatFit(40, 92, 6)).toBe(1)
    expect(tilesThatFit(2000, 76, 6)).toBe(6)
  })
  it('shows all that fit, else one fewer and a +N tile', () => {
    expect(stripPlan(1, 3)).toEqual({ shown: 1, more: 0 })
    expect(stripPlan(3, 3)).toEqual({ shown: 3, more: 0 })
    expect(stripPlan(8, 3)).toEqual({ shown: 2, more: 6 })
    expect(stripPlan(12, 6)).toEqual({ shown: 5, more: 7 })
    // One tile of room: the picture alone, never a +N tile past the edge.
    expect(stripPlan(5, 1)).toEqual({ shown: 1, more: 0 })
  })
  it('shares the row between the tiles that fit, up to the largest size', () => {
    expect(tileWidth(240, 76, 104, 6)).toBe(76) // 3 × 76 + 12 = 240
    expect(tileWidth(260, 76, 104, 6)).toBe(82)
    expect(tileWidth(560, 76, 104, 6)).toBe(88) // 6 tiles
    expect(tileWidth(1000, 76, 104, 6)).toBe(104)
    expect(tileWidth(50, 76, 104, 6)).toBe(50)
  })
  it('a strip with room for one tile pairs a picture with its +N (review #236)', () => {
    // The agents pane at a 1100px window: a 125px strip, 104px tiles.
    expect(fitStrip(125, 64, 104, 6, 3)).toEqual({ room: 2, tile: 59 })
    expect(fitStrip(125, 64, 104, 6, 1)).toEqual({ room: 1, tile: 104 })
    expect(fitStrip(90, 64, 104, 6, 3)).toEqual({ room: 1, tile: 90 })
    expect(Math.floor((90 - 6) / 2)).toBeLessThan(PAIR_MIN)
    expect(fitStrip(560, 76, 104, 6, 9)).toEqual({ room: 6, tile: 88 })
  })
})
