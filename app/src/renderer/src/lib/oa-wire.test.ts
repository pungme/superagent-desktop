import { describe, it, expect } from 'vitest'
import { crispLine, crispY, wirePath, WIRE_R } from './oa-wire'

describe("the opened agent's wire is one path", () => {
  it('goes down, round one bend of the list radius, and into the card', () => {
    const d = wirePath({ x: 6.5, y0: 20, y1: 80, x1: 20 })
    expect(d).toBe(`M6.5 20V${80 - WIRE_R}A${WIRE_R} ${WIRE_R} 0 0 0 ${6.5 + WIRE_R} 80H20`)
    // One move, so one continuous stroke: no second piece to overlap at the joint.
    expect(d.match(/M/g)).toHaveLength(1)
  })
  it('never bends wider than the room it has', () => {
    expect(wirePath({ x: 0, y0: 0, y1: 4, x1: 30 })).toContain('A4 4')
    expect(wirePath({ x: 0, y0: 0, y1: 40, x1: 3 })).toContain('A3 3')
  })
})

describe('the stroke lands on whole device pixels', () => {
  const edges = (x: number, w: number, dpr: number): number[] => [(x - w / 2) * dpr, (x + w / 2) * dpr]
  for (const dpr of [1, 2, 3]) {
    it(`at ${dpr}x`, () => {
      for (const raw of [5.25, 6, 6.4, 816.19]) {
        const { w, x } = crispLine(raw, dpr)
        for (const e of edges(x, w, dpr)) expect(Math.abs(e - Math.round(e))).toBeLessThan(1e-9)
        const y = crispY(raw, w, dpr)
        for (const e of edges(y, w, dpr)) expect(Math.abs(e - Math.round(e))).toBeLessThan(1e-9)
      }
    })
  }
  it('is 1px at 1x and 1.5px (three device pixels) at 2x, like the list', () => {
    expect(crispLine(6, 1).w).toBe(1)
    expect(crispLine(6, 2).w).toBe(1.5)
  })
})
