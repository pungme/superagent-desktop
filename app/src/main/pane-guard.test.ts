import { describe, it, expect } from 'vitest'
import { clampToContent, paneIsStale, PANE_ALIVE_MS } from './pane-guard'

const content = { width: 1800, height: 1000 }
const zero = { x: 0, y: 0, width: 0, height: 0 }

describe('clampToContent', () => {
  it('leaves a pane inside the window alone', () => {
    const b = { x: 100, y: 50, width: 800, height: 600 }
    expect(clampToContent(b, content)).toEqual(b)
  })
  it('cuts a pane that spills past the right and bottom edges', () => {
    expect(clampToContent({ x: 1000, y: 500, width: 2000, height: 2000 }, content)).toEqual({
      x: 1000, y: 500, width: 800, height: 500
    })
  })
  it('cuts a pane that starts left of or above the window', () => {
    expect(clampToContent({ x: -50, y: -20, width: 300, height: 300 }, content)).toEqual({
      x: 0, y: 0, width: 250, height: 280
    })
  })
  it('collapses empty, negative, NaN and fully outside rects', () => {
    expect(clampToContent({ x: 0, y: 0, width: 0, height: 10 }, content)).toEqual(zero)
    expect(clampToContent({ x: 0, y: 0, width: -5, height: 10 }, content)).toEqual(zero)
    expect(clampToContent({ x: NaN, y: 0, width: 10, height: 10 }, content)).toEqual(zero)
    expect(clampToContent({ x: 5000, y: 0, width: 10, height: 10 }, content)).toEqual(zero)
  })
  it('collapses everything while the window has no size', () => {
    expect(clampToContent({ x: 0, y: 0, width: 10, height: 10 }, { width: 0, height: 0 })).toEqual(zero)
  })
})

describe('paneIsStale', () => {
  it('is false right after a heartbeat and true after the limit', () => {
    expect(paneIsStale(1000, 1000 + PANE_ALIVE_MS)).toBe(false)
    expect(paneIsStale(1000, 1001 + PANE_ALIVE_MS)).toBe(true)
  })
  it('is false for a pane never heard from (not tracked)', () => {
    expect(paneIsStale(undefined, 99999)).toBe(false)
  })
})
