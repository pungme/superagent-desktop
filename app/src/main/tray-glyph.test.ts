import { describe, it, expect } from 'vitest'
import { GLYPH_SIZE, trayGlyph } from './tray-glyph'

/** Alpha at a point of the 32×32 glyph, 0–255. */
const alpha = (buf: Buffer, x: number, y: number): number => buf[(y * GLYPH_SIZE + x) * 4 + 3]
const inked = (buf: Buffer): number => {
  let n = 0
  for (let i = 3; i < buf.length; i += 4) if (buf[i] > 0) n++
  return n
}

/**
 * The icon was once an SVG that nativeImage could not read: an empty image,
 * an invisible menu bar item. These hold the drawing to something visible.
 */
describe('trayGlyph', () => {
  it('draws something in every state', () => {
    for (const state of ['idle', 'listening', 'working', 'needs-you'] as const) {
      const g = trayGlyph(state, true)
      expect(g.length).toBe(GLYPH_SIZE * GLYPH_SIZE * 4)
      expect(inked(g)).toBeGreaterThan(80)
    }
  })

  it('listening is its own picture: bars where the middle square was', () => {
    const idle = trayGlyph('idle', true)
    const listening = trayGlyph('listening', true)
    expect(listening.equals(idle)).toBe(false)
    expect(alpha(listening, 16, 16)).toBeGreaterThan(200)
    expect(alpha(listening, 16, 11)).toBeGreaterThan(200)
    expect(alpha(listening, 11, 11)).toBe(0)
    expect(trayGlyph('needs-you', true).equals(listening)).toBe(false)
  })

  it('is black, so macOS can tint it as a template', () => {
    const g = trayGlyph('working', true)
    for (let i = 0; i < g.length; i += 4) expect(g[i] + g[i + 1] + g[i + 2]).toBe(0)
  })

  it('has the mark’s outline down its left side, and its solid middle', () => {
    expect(alpha(trayGlyph('idle', true), 3, 16)).toBeGreaterThan(200)
    expect(alpha(trayGlyph('idle', true), 16, 16)).toBeGreaterThan(200)
    // Between the two: clear.
    expect(alpha(trayGlyph('idle', true), 8, 16)).toBe(0)
  })

  it('working is a ring with a gap: clear in the middle, ink on the ring', () => {
    const w = trayGlyph('working', true)
    expect(alpha(w, 16, 16)).toBe(0)
    expect(alpha(w, 10, 16)).toBeGreaterThan(150)
    expect(w.equals(trayGlyph('idle', true))).toBe(false)
  })

  it('shows a dot in the corner only when a chat needs you', () => {
    expect(alpha(trayGlyph('idle', true), 26, 6)).toBe(0)
    expect(alpha(trayGlyph('working', true), 26, 6)).toBe(0)
    expect(alpha(trayGlyph('needs-you', true), 26, 6)).toBeGreaterThan(200)
  })

  it('fades the mark when the relay is not connected', () => {
    expect(alpha(trayGlyph('idle', false), 3, 16)).toBeLessThan(
      alpha(trayGlyph('idle', true), 3, 16)
    )
  })
})

describe('the four menu-bar states look different', () => {
  it('no two states draw the same pixels', () => {
    const states = ['idle', 'listening', 'working', 'needs-you'] as const
    const pics = states.map((s) => trayGlyph(s, true).toString('hex'))
    expect(new Set(pics).size).toBe(4)
  })
})
