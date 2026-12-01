import { describe, expect, it } from 'vitest'
import { EDGE, GAP, PEEK_W, placePeek } from './peek-place'

const view = { width: 1440, height: 900 }

describe('placePeek', () => {
  it('sits left of a row in the agents column, level with its top, never over the row', () => {
    const row = { left: 1000, top: 200, right: 1400, bottom: 234 }
    const p = placePeek(row, { height: 180 }, view)
    expect(p).toEqual({ left: 1000 - GAP - PEEK_W, top: 200, side: 'left', through: false })
    expect(p.left + PEEK_W).toBeLessThan(row.left)
  })

  it('stays inside the window at the bottom and the top', () => {
    const low = placePeek({ left: 1000, top: 860, right: 1400, bottom: 894 }, { height: 200 }, view)
    expect(low.top).toBe(900 - 200 - EDGE)
    const high = placePeek({ left: 1000, top: -20, right: 1400, bottom: 14 }, { height: 200 }, view)
    expect(high.top).toBe(EDGE)
  })

  it('with no room on the left lies under the row and lets the pointer through', () => {
    const row = { left: 60, top: 200, right: 420, bottom: 234 }
    const p = placePeek(row, { height: 180 }, view)
    expect(p.side).toBe('below')
    expect(p.through).toBe(true)
    expect(p.top).toBe(240)
  })

  it('goes above the row when there is no room below', () => {
    const row = { left: 60, top: 800, right: 420, bottom: 834 }
    const p = placePeek(row, { height: 180 }, view)
    expect(p.side).toBe('above')
    expect(p.top + 180).toBeLessThanOrEqual(row.top)
  })
})
