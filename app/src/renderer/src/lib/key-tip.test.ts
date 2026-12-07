import { describe, expect, it } from 'vitest'
import { keyTipKeys, placeKeyTip } from './key-tip'

const view = { width: 1000, height: 700 }
const tip = { width: 120, height: 28 }

describe('placeKeyTip', () => {
  it('sits above the button, centred, clear of it', () => {
    const a = { left: 500, top: 600, width: 30, height: 30 }
    const at = placeKeyTip(a, tip, view)
    expect(at.side).toBe('above')
    expect(at.left).toBe(455)
    expect(at.top + tip.height).toBeLessThanOrEqual(a.top - 8)
  })

  it('stays inside the window at the right edge (the send button)', () => {
    const a = { left: 960, top: 640, width: 32, height: 32 }
    const at = placeKeyTip(a, tip, view)
    expect(at.left + tip.width).toBeLessThanOrEqual(view.width - 8)
  })

  it('stays inside the window at the left edge', () => {
    const at = placeKeyTip({ left: 2, top: 300, width: 20, height: 20 }, tip, view)
    expect(at.left).toBe(8)
  })

  it('goes below when there is no room above, still off the button', () => {
    const a = { left: 400, top: 10, width: 30, height: 30 }
    const at = placeKeyTip(a, tip, view)
    expect(at.side).toBe('below')
    expect(at.top).toBeGreaterThanOrEqual(a.top + a.height + 8)
  })

  it('a wide tip in a narrow window is pinned to the edge, never past it', () => {
    const at = placeKeyTip(
      { left: 300, top: 400, width: 30, height: 30 },
      { width: 330, height: 40 },
      { width: 340, height: 500 }
    )
    expect(at.left).toBe(8)
  })
})

describe('keyTipKeys', () => {
  it('splits two ways of doing it', () => {
    expect(keyTipKeys('⌘.|Esc')).toEqual(['⌘.', 'Esc'])
    expect(keyTipKeys('↩')).toEqual(['↩'])
    expect(keyTipKeys(undefined)).toEqual([])
    expect(keyTipKeys('')).toEqual([])
  })
})
